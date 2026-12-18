(function () {
  var btn = document.getElementById('offline-cache-btn');
  var labelEl = document.getElementById('offline-cache-label');
  var metaEl = document.getElementById('offline-cache-meta');
  var footerEl = btn ? btn.closest('.sidebar-footer') : null;

  if (!('serviceWorker' in navigator) || !('caches' in window)) {
    if (footerEl) footerEl.hidden = true;
    return;
  }

  var STORAGE_WANTED = 'bhajan-sangrah-offline-wanted';
  var SESSION_AUTO_CACHE = 'bhajan-sangrah-auto-cache';

  var base = document.body.getAttribute('data-site-base') || '/';
  if (!base.endsWith('/')) base += '/';

  var swRegistration = null;
  var lastStatus = null;
  var isCaching = false;
  var toastTimer = null;

  function toDevaNum(n) {
    var deva = '०१२३४५६७८९';
    return String(n)
      .split('')
      .map(function (d) {
        return deva[Number(d)] || d;
      })
      .join('');
  }

  function formatMb(bytes) {
    if (!bytes || bytes <= 0) return '';
    var mb = Math.max(1, Math.round(bytes / (1024 * 1024)));
    return toDevaNum(mb) + ' MB';
  }

  function showToast(message) {
    var existing = document.getElementById('pwa-toast') || document.getElementById('share-toast');
    if (existing) existing.remove();
    if (toastTimer) window.clearTimeout(toastTimer);

    var toast = document.createElement('div');
    toast.id = 'pwa-toast';
    toast.className = 'share-toast';
    toast.setAttribute('role', 'status');
    toast.textContent = message;
    document.body.appendChild(toast);

    toastTimer = window.setTimeout(function () {
      toast.remove();
      toastTimer = null;
    }, 3000);
  }

  function wasPreviouslySaved() {
    try {
      return localStorage.getItem(STORAGE_WANTED) === '1';
    } catch (e) {
      return false;
    }
  }

  function markWanted() {
    try {
      localStorage.setItem(STORAGE_WANTED, '1');
    } catch (e) {
      /* ignore */
    }
  }

  function renderOfflineButton(state, info) {
    if (!btn || !labelEl || !metaEl) return;
    btn.classList.remove('is-cached', 'is-caching', 'is-error', 'is-update');
    btn.removeAttribute('aria-busy');
    btn.disabled = false;

    if (state === 'caching') {
      var completed = info && typeof info.completed === 'number' ? info.completed : 0;
      var total = info && typeof info.total === 'number' ? info.total : 0;
      var pct = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;
      btn.classList.add('is-caching');
      btn.setAttribute('aria-busy', 'true');
      btn.disabled = true;
      btn.style.setProperty('--offline-progress', pct + '%');
      labelEl.textContent = 'सहेजा जा रहा है…';
      metaEl.textContent = total > 0 ? toDevaNum(completed) + ' / ' + toDevaNum(total) : 'कृपया प्रतीक्षा करें';
      return;
    }

    btn.style.removeProperty('--offline-progress');

    if (state === 'cached') {
      var count = info && info.total ? info.total : 0;
      btn.classList.add('is-cached');
      labelEl.textContent = 'ऑफ़लाइन सहेजा गया';
      metaEl.textContent =
        (count ? toDevaNum(count) + ' फ़ाइलें · ' : '') + 'पुनः सहेजें';
      return;
    }

    if (state === 'error') {
      var failed = info && info.failed ? info.failed : 0;
      btn.classList.add('is-error');
      labelEl.textContent = 'पुनः प्रयास करें';
      metaEl.textContent = failed ? toDevaNum(failed) + ' फ़ाइलें बाकी' : 'सहेजना पूरा नहीं हुआ';
      return;
    }

    if (state === 'needs-update') {
      btn.classList.add('is-update');
      labelEl.textContent = 'ऑफ़लाइन अपडेट करें';
      var mbUpdate = formatMb(info && info.totalBytes);
      metaEl.textContent = mbUpdate ? 'नया संग्रह · ' + mbUpdate : 'नया संग्रह सहेजें';
      return;
    }

    labelEl.textContent = 'ऑफ़लाइन सहेजें';
    var mb = formatMb(info && info.totalBytes);
    metaEl.textContent = mb ? 'पूरा संग्रह · ' + mb : 'पूरा भजन संग्रह';
  }

  function applyStatus(status) {
    if (!status) return;
    lastStatus = status;
    if (status.inProgress) {
      isCaching = true;
      renderOfflineButton('caching', {
        completed: status.cachedCount || 0,
        total: status.total || 0,
      });
      return;
    }
    if (status.cached) {
      isCaching = false;
      markWanted();
      renderOfflineButton('cached', status);
      return;
    }
    isCaching = false;
    if (wasPreviouslySaved()) {
      renderOfflineButton('needs-update', status);
    } else {
      renderOfflineButton('idle', status);
    }
  }

  function getActiveWorker() {
    return navigator.serviceWorker.ready.then(function (reg) {
      swRegistration = reg;
      return reg.active || navigator.serviceWorker.controller;
    });
  }

  function sendSwRequest(payload, timeoutMs) {
    return getActiveWorker().then(function (worker) {
      if (!worker) return null;
      return new Promise(function (resolve) {
        var channel = new MessageChannel();
        var timer = null;
        if (timeoutMs) {
          timer = window.setTimeout(function () {
            resolve(null);
          }, timeoutMs);
        }
        channel.port1.onmessage = function (event) {
          if (timer) window.clearTimeout(timer);
          resolve(event.data || null);
        };
        worker.postMessage(payload, [channel.port2]);
      });
    });
  }

  function refreshOfflineStatus() {
    return sendSwRequest({ type: 'GET_OFFLINE_STATUS' }, 4000)
      .then(function (status) {
        if (status) applyStatus(status);
        return status;
      })
      .catch(function () {
        return null;
      });
  }

  function startCacheAll(force) {
    isCaching = true;
    markWanted();
    renderOfflineButton('caching', {
      completed: 0,
      total: lastStatus && lastStatus.total ? lastStatus.total : 0,
    });
    return getActiveWorker()
      .then(function (worker) {
        if (!worker) {
          isCaching = false;
          renderOfflineButton('error', {});
          return;
        }
        worker.postMessage({ type: 'CACHE_ALL', force: Boolean(force) });
      })
      .catch(function () {
        isCaching = false;
        renderOfflineButton('error', {});
      });
  }

  function handleOfflineButtonClick() {
    if (isCaching) return;

    if (navigator.onLine === false) {
      if (lastStatus && lastStatus.cached) {
        showToast('ऑफ़लाइन संग्रह पहले से सहेजा गया है');
      } else {
        showToast('इंटरनेट कनेक्शन नहीं है');
      }
      return;
    }

    var forceRefresh = Boolean(lastStatus && lastStatus.cached);
    isCaching = true;
    markWanted();
    renderOfflineButton('caching', {
      completed: 0,
      total: lastStatus && lastStatus.total ? lastStatus.total : 0,
    });

    var checkUpdate = swRegistration
      ? swRegistration.update().catch(function () {
          return null;
        })
      : Promise.resolve(null);

    checkUpdate.then(function () {
      if (swRegistration && (swRegistration.installing || swRegistration.waiting)) {
        try {
          sessionStorage.setItem(SESSION_AUTO_CACHE, '1');
        } catch (e) {
          /* ignore */
        }
        if (swRegistration.waiting) {
          swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
        }
        return;
      }
      startCacheAll(forceRefresh);
    });
  }

  if (btn) {
    btn.addEventListener('click', handleOfflineButtonClick);
  }

  navigator.serviceWorker.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || !data.type) return;

    if (data.type === 'OFFLINE_CACHE_PROGRESS') {
      isCaching = true;
      renderOfflineButton('caching', data);
      return;
    }

    if (data.type === 'OFFLINE_CACHE_DONE') {
      isCaching = false;
      lastStatus = data;
      if (data.ok) {
        markWanted();
        renderOfflineButton('cached', data);
        showToast('पूरा भजन संग्रह ऑफ़लाइन के लिए सहेजा गया');
      } else {
        renderOfflineButton('error', data);
        showToast('कुछ फ़ाइलें सहेजी नहीं जा सकीं');
      }
    }
  });

  function showUpdateBanner(registration) {
    if (document.getElementById('pwa-update')) return;
    var bar = document.createElement('div');
    bar.id = 'pwa-update';
    bar.className = 'pwa-update';
    bar.setAttribute('role', 'status');
    bar.innerHTML =
      '<p class="pwa-update__text">नया संस्करण उपलब्ध है — ताज़ा भजन लोड करें।</p>' +
      '<button type="button" class="pwa-update__btn">रीफ़्रेश</button>';
    bar.querySelector('.pwa-update__btn').addEventListener('click', function () {
      var waiting = registration.waiting;
      if (waiting) {
        waiting.postMessage({ type: 'SKIP_WAITING' });
        return;
      }
      window.location.reload();
    });
    document.body.appendChild(bar);
  }

  function trackWaitingWorker(registration) {
    if (registration.waiting) {
      showUpdateBanner(registration);
      return;
    }
    registration.addEventListener('updatefound', function () {
      var worker = registration.installing;
      if (!worker) return;
      worker.addEventListener('statechange', function () {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
          showUpdateBanner(registration);
        }
      });
    });
  }

  var reloaded = false;
  var hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', function () {
    if (!hadController) {
      hadController = true;
      refreshOfflineStatus();
      return;
    }
    if (reloaded) return;
    reloaded = true;
    window.location.reload();
  });

  window.addEventListener('load', function () {
    navigator.serviceWorker
      .register(base + 'sw.js', { scope: base })
      .then(function (registration) {
        swRegistration = registration;
        trackWaitingWorker(registration);
        setInterval(function () {
          registration.update();
        }, 60 * 60 * 1000);

        var shouldAutoCache = false;
        try {
          shouldAutoCache = sessionStorage.getItem(SESSION_AUTO_CACHE) === '1';
          if (shouldAutoCache) sessionStorage.removeItem(SESSION_AUTO_CACHE);
        } catch (e) {
          /* ignore */
        }

        if (shouldAutoCache) {
          startCacheAll(false);
        } else {
          refreshOfflineStatus();
        }
      })
      .catch(function () {
        if (footerEl) footerEl.hidden = true;
      });
  });
})();
