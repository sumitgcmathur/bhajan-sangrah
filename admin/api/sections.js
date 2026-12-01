const path = require('path');
const { requireAuth, sendJson, readBody } = require('../lib/http');
const {
  getFile,
  getFileSha,
  putFile,
  listDir,
  commitTreeChanges,
} = require('../lib/github');
const {
  parseSectionsYaml,
  parseBhajanYaml,
  serializeBhajanDoc,
} = require('../lib/yaml-bridge');

const { dumpSectionsDoc } = require(path.join(
  __dirname,
  '..',
  '..',
  'scripts',
  'lib',
  'yaml-io',
));

const SECTIONS_PATH = 'content/sections.yaml';
const SECTIONS_HEADER = '# Master section index — edit via add-section.js or directly\n';
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,48}$/;
const RESERVED_SLUGS = new Set(['index', 'home', 'assets', 'docs', 'api', 'content', 'admin']);
const VALID_ORDERS = new Set(['file', 'title']);

function formatSection(s) {
  return {
    slug: s.slug,
    folder: s.folder || s.slug,
    title: s.title,
    banner: s.banner || '',
    grouped: Boolean(s.grouped),
    bhajan_order: s.bhajan_order === 'file' ? 'file' : 'title',
    count_unit: s.count_unit || '',
    exclude_from_bhajan_count: Boolean(s.exclude_from_bhajan_count),
  };
}

function serializeSections(config) {
  return SECTIONS_HEADER + dumpSectionsDoc(config);
}

async function loadSectionsConfig(token) {
  const file = await getFile(SECTIONS_PATH, token);
  if (!file) {
    const err = new Error('sections.yaml not found');
    err.status = 500;
    throw err;
  }
  return { config: parseSectionsYaml(file.content), sha: file.sha };
}

function cleanTitle(raw) {
  return String(raw || '').replace(/[\r\n]+/g, ' ').trim();
}

function cleanSlug(raw) {
  return String(raw || '').trim().toLowerCase();
}

async function handleGet(req, res, session) {
  const { config } = await loadSectionsConfig(session.accessToken);
  sendJson(res, 200, {
    site_title: config.site_title,
    sthayi_connect: config.sthayi_connect,
    home_banner: config.home_banner || '',
    github: {
      owner: process.env.GITHUB_OWNER || '',
      repo: process.env.GITHUB_REPO || '',
    },
    sections: (config.sections || []).map(formatSection),
  });
}

async function handlePost(req, res, session) {
  const body = await readBody(req);
  const title = cleanTitle(body?.title);
  const slug = cleanSlug(body?.slug);
  const grouped = Boolean(body?.grouped);
  const bhajanOrder = String(body?.bhajan_order || 'title').trim().toLowerCase();
  const countUnit = cleanTitle(body?.count_unit);

  if (!title) {
    sendJson(res, 400, { error: 'Section title is required' });
    return;
  }
  if (!SLUG_RE.test(slug) || RESERVED_SLUGS.has(slug)) {
    sendJson(res, 400, {
      error: 'Slug must be lowercase letters, numbers, or hyphens (e.g. sant-vani)',
    });
    return;
  }
  if (!VALID_ORDERS.has(bhajanOrder)) {
    sendJson(res, 400, { error: 'bhajan_order must be "file" or "title"' });
    return;
  }

  const { config, sha } = await loadSectionsConfig(session.accessToken);
  const existing = config.sections || [];
  if (existing.some((s) => s.slug === slug || (s.folder || s.slug) === slug)) {
    sendJson(res, 409, { error: `Section "${slug}" already exists` });
    return;
  }

  const newSection = {
    slug,
    folder: slug,
    google_path: slug,
    title,
    ...(grouped ? { grouped: true } : {}),
    ...(bhajanOrder === 'file' ? { bhajan_order: 'file' } : {}),
    ...(countUnit ? { count_unit: countUnit } : {}),
  };

  config.sections = [...existing, newSection];
  const yaml = serializeSections(config);
  await putFile(
    SECTIONS_PATH,
    yaml,
    `admin: add section ${title} (${slug})`,
    session.accessToken,
    sha,
  );

  sendJson(res, 201, {
    section: formatSection(newSection),
    sections: config.sections.map(formatSection),
  });
}

async function collectSwarachitGroupUpdates(oldTitle, newTitle, token) {
  const items = await listDir('content/swarachit', token);
  const yamlFiles = items.filter((f) => f.type === 'file' && /\.ya?ml$/i.test(f.name));
  const updates = [];
  for (const item of yamlFiles) {
    const filePath = `content/swarachit/${item.name}`;
    const file = await getFile(filePath, token);
    if (!file) continue;
    const doc = parseBhajanYaml(file.content);
    if (String(doc.group || '').trim() === oldTitle) {
      doc.group = newTitle;
      updates.push({ path: filePath, content: serializeBhajanDoc(doc) });
    }
  }
  return updates;
}

async function handlePatch(req, res, session) {
  const body = await readBody(req);
  const { config, sha } = await loadSectionsConfig(session.accessToken);
  const sections = config.sections || [];

  // Reorder all sections
  if (Array.isArray(body?.order)) {
    const order = body.order.map((s) => String(s || '').trim()).filter(Boolean);
    if (order.length !== sections.length || new Set(order).size !== sections.length) {
      sendJson(res, 400, { error: 'order must list every section slug once' });
      return;
    }
    const bySlug = new Map(sections.map((s) => [s.slug, s]));
    const reordered = [];
    for (const slug of order) {
      const sec = bySlug.get(slug);
      if (!sec) {
        sendJson(res, 400, { error: `Unknown section in order: ${slug}` });
        return;
      }
      reordered.push(sec);
    }
    config.sections = reordered;
    const yaml = serializeSections(config);
    await putFile(SECTIONS_PATH, yaml, 'admin: reorder sections', session.accessToken, sha);
    sendJson(res, 200, { sections: config.sections.map(formatSection) });
    return;
  }

  // Rename / update a single section
  const slug = cleanSlug(body?.slug);
  if (!slug) {
    sendJson(res, 400, { error: 'slug or order required' });
    return;
  }
  const section = sections.find((s) => s.slug === slug);
  if (!section) {
    sendJson(res, 404, { error: 'Unknown section' });
    return;
  }

  const nextTitle = body?.title !== undefined ? cleanTitle(body.title) : section.title;
  if (!nextTitle) {
    sendJson(res, 400, { error: 'Section title cannot be empty' });
    return;
  }

  const oldTitle = String(section.title || '').trim();
  section.title = nextTitle;

  if (body?.grouped !== undefined) {
    if (body.grouped) section.grouped = true;
    else delete section.grouped;
  }
  if (body?.bhajan_order !== undefined) {
    const orderVal = String(body.bhajan_order || '').trim().toLowerCase();
    if (!VALID_ORDERS.has(orderVal)) {
      sendJson(res, 400, { error: 'bhajan_order must be "file" or "title"' });
      return;
    }
    section.bhajan_order = orderVal;
  }
  if (body?.count_unit !== undefined) {
    const cu = cleanTitle(body.count_unit);
    if (cu) section.count_unit = cu;
    else delete section.count_unit;
  }

  const yaml = serializeSections(config);
  const titleChanged = oldTitle && oldTitle !== nextTitle;
  const msg = titleChanged
    ? `admin: rename section ${slug} → ${nextTitle}`
    : `admin: update section ${slug}`;

  const groupUpdates =
    titleChanged && slug !== 'swarachit'
      ? await collectSwarachitGroupUpdates(oldTitle, nextTitle, session.accessToken)
      : [];

  if (groupUpdates.length) {
    await commitTreeChanges(
      {
        updates: [{ path: SECTIONS_PATH, content: yaml }, ...groupUpdates],
        message: msg,
      },
      session.accessToken,
    );
  } else {
    await putFile(SECTIONS_PATH, yaml, msg, session.accessToken, sha);
  }

  sendJson(res, 200, {
    section: formatSection(section),
    sections: config.sections.map(formatSection),
    groupsUpdated: groupUpdates.length,
  });
}

async function handleDelete(req, res, session) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  let slug = cleanSlug(url.searchParams.get('slug'));
  if (!slug) {
    const body = await readBody(req).catch(() => null);
    slug = cleanSlug(body?.slug);
  }
  if (!slug) {
    sendJson(res, 400, { error: 'slug required' });
    return;
  }

  const { config, sha } = await loadSectionsConfig(session.accessToken);
  const sections = config.sections || [];
  const target = sections.find((s) => s.slug === slug);
  if (!target) {
    sendJson(res, 404, { error: 'Unknown section' });
    return;
  }
  if (sections.length <= 1) {
    sendJson(res, 400, { error: 'Cannot delete the last remaining section' });
    return;
  }

  const remaining = sections.filter((s) => s.slug !== slug);
  const folder = target.folder || target.slug;
  const folderShared = remaining.some((s) => (s.folder || s.slug) === folder);

  const deletes = [];
  if (!folderShared && folder && !folder.includes('..')) {
    const dirItems = await listDir(`content/${folder}`, session.accessToken);
    for (const item of dirItems) {
      if (item.type === 'file') {
        deletes.push(`content/${folder}/${item.name}`);
      }
    }
  }

  const protectedAssets = new Set([
    config.home_banner,
    config.site_icon,
    ...remaining.map((s) => s.banner),
  ].filter(Boolean));

  const assetCandidates = [
    target.banner && !protectedAssets.has(target.banner) ? target.banner : null,
    slug !== 'home' ? `assets/banners/${slug}.jpg` : null,
    slug !== 'home' ? `assets/menu/${slug}.jpg` : null,
  ].filter(Boolean);

  for (const assetPath of new Set(assetCandidates)) {
    if (protectedAssets.has(assetPath)) continue;
    const assetSha = await getFileSha(assetPath, session.accessToken);
    if (assetSha) deletes.push(assetPath);
  }

  config.sections = remaining;
  const yaml = serializeSections(config);
  const msg = `admin: delete section ${target.title || slug} (${slug})`;

  if (deletes.length) {
    await commitTreeChanges(
      {
        updates: [{ path: SECTIONS_PATH, content: yaml }],
        deletes,
        message: msg,
      },
      session.accessToken,
    );
  } else {
    await putFile(SECTIONS_PATH, yaml, msg, session.accessToken, sha);
  }

  sendJson(res, 200, {
    deleted: slug,
    deletedFiles: deletes.length,
    sections: config.sections.map(formatSection),
  });
}

module.exports = async (req, res) => {
  const session = await requireAuth(req, res);
  if (!session) return;

  try {
    if (req.method === 'GET') {
      await handleGet(req, res, session);
    } else if (req.method === 'POST') {
      await handlePost(req, res, session);
    } else if (req.method === 'PATCH') {
      await handlePatch(req, res, session);
    } else if (req.method === 'DELETE') {
      await handleDelete(req, res, session);
    } else {
      sendJson(res, 405, { error: 'Method not allowed' });
    }
  } catch (e) {
    sendJson(res, e.status || 500, { error: e.message });
  }
};
