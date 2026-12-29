(function () {
  'use strict';

  var cfg = window.VERCEL2CF_CONFIG || {
    proPriceLabel: '$15',
    unlockPrefix: 'V2CF-PRO-'
  };
  var Engine = window.Vercel2CFEngine;

  var state = {
    files: [],
    lastResult: null,
    lastEstimate: null,
    proUnlocked: (typeof window !== "undefined" && !!window.VERCEL2CF_CONFIG && window.VERCEL2CF_CONFIG.offlinePro === true)
  };

  var SAMPLE_FILES = [
    {
      name: 'package.json',
      content: JSON.stringify({
        name: 'acme-marketing-app',
        scripts: { dev: 'next dev', build: 'next build' },
        dependencies: {
          next: '15.2.0',
          react: '19.0.0',
          sharp: '^0.33.5',
          '@vercel/analytics': '^1.4.1',
          '@vercel/kv': '^3.0.0'
        }
      }, null, 2)
    },
    {
      name: 'vercel.json',
      content: JSON.stringify({
        crons: [{ path: '/api/digest', schedule: '0 6 * * *' }],
        redirects: [{ source: '/old-pricing', destination: '/pricing', permanent: true }],
        rewrites: [{ source: '/docs/:path*', destination: 'https://docs.example.invalid/:path*' }],
        headers: [
          {
            source: '/(.*)',
            headers: [{ key: 'X-Frame-Options', value: 'DENY' }]
          }
        ],
        functions: { 'app/api/**/*.ts': { maxDuration: 30 } }
      }, null, 2)
    },
    {
      name: 'app/api/og/route.ts',
      content: "export const runtime = 'edge';\nimport fs from 'fs';\nexport async function GET() {\n  fs.writeFileSync('/tmp/cache.txt', 'ok');\n  return new Response('/_vercel/image?url=https://app.example.invalid/hero.png');\n}\n"
    },
    {
      name: '.env.example',
      content: "NEXT_PUBLIC_SITE_URL=https://app.example.invalid\nDATABASE_URL=\nSTRIPE_WEBHOOK_SECRET=\nRESEND_API_KEY=\n"
    }
  ];

  function $(id) { return document.getElementById(id); }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }


  function loadProState() {
    updateProUi();
  }

  function updateProUi() {
    var badge = $('pro-status');
    var note = $('pro-price-note');
    if (note) note.textContent = cfg.proPriceLabel || '$15';
    if (badge) {
      badge.textContent = state.proUnlocked
        ? 'Pro Unlocked (Multi-File Batch + Runbook Export)'
        : 'Free Mode: 1 file at a time · Pro (' + (cfg.proPriceLabel || '$15') + '): multi-file batch + Markdown/JSON runbook export';
      badge.className = state.proUnlocked ? 'badge green' : 'badge orange';
    }
  }

  function renderFilePills() {
    var box = $('file-pills');
    if (!box) return;
    if (!state.files.length) {
      box.innerHTML = '<span class="note">No files loaded yet. Drop files or click "Load Synthetic Sample".</span>';
      return;
    }
    box.innerHTML = state.files.map(function (f) {
      return '<span class="pill">' + escapeHtml(f.name) + '</span>';
    }).join('');
  }

  function runAudit() {
    var pastedName = ($('paste-name').value || 'pasted-config.txt').trim();
    var pastedContent = $('paste-content').value || '';
    var toScan = state.files.slice();
    if (pastedContent.trim()) {
      toScan.push({ name: pastedName, content: pastedContent });
    }
    if (!toScan.length) {
      $('audit-summary').innerHTML = '<p class="note">Paste a config file or load the synthetic sample to run an offline check.</p>';
      return;
    }
    if (!state.proUnlocked && toScan.length > 1) {
      toScan = [toScan[0]];
      $('batch-notice').style.display = 'block';
    } else {
      $('batch-notice').style.display = 'none';
    }

    var res = Engine.analyzeFiles(toScan);
    state.lastResult = res;

    $('stat-framework').textContent = res.framework;
    $('stat-blockers').textContent = String(res.counts.blocker);
    $('stat-warnings').textContent = String(res.counts.warning);
    $('stat-envkeys').textContent = String(res.envKeys.length);

    var findingsHtml = res.findings.map(function (f) {
      return '<div class="finding ' + escapeHtml(f.severity) + '">'
        + '<div class="finding-head"><strong>' + escapeHtml(f.title) + '</strong>'
        + '<span class="sev ' + escapeHtml(f.severity) + '">' + escapeHtml(f.severity) + ' · ' + escapeHtml(f.file) + '</span></div>'
        + '<p style="margin:6px 0 4px;font-size:13.5px;">' + escapeHtml(f.detail) + '</p>'
        + '<p class="note" style="margin:0;"><strong>Recommended step:</strong> ' + escapeHtml(f.action) + '</p>'
        + '</div>';
    }).join('');

    if (res.redactedTotal > 0 || res.strippedEnvValues > 0) {
      findingsHtml = '<div class="finding info"><div class="finding-head"><strong>Local Secret Hygiene Active</strong><span class="sev info">MASKED</span></div>'
        + '<p style="margin:6px 0 0;font-size:13px;">Automatically masked ' + (res.redactedTotal + res.strippedEnvValues) + ' token/value pattern(s) in memory. Raw secret values are never displayed or exported.</p></div>'
        + findingsHtml;
    }
    $('audit-summary').innerHTML = findingsHtml;

    $('out-wrangler').textContent = res.starter.wranglerJsonc;
    $('out-headers').textContent = res.starter.headersFile;
    $('out-redirects').textContent = res.starter.redirectsFile;
    $('out-envkeys').innerHTML = res.envKeys.length
      ? res.envKeys.map(function (k) { return '<span class="pill">' + escapeHtml(k) + '</span>'; }).join('')
      : '<span class="note">No `.env.example` keys loaded yet.</span>';

    $('out-checklist').innerHTML = res.starter.checklist.map(function (item, idx) {
      return '<label class="checklist-item"><input type="checkbox" id="chk-' + idx + '"><span>' + escapeHtml(item) + '</span></label>';
    }).join('');
  }

  function runEstimator() {
    var est = Engine.estimateCosts({
      monthlyRequestsM: $('est-req').value,
      bandwidthGb: $('est-bw').value,
      ssrSharePct: $('est-ssr').value,
      teamSeats: $('est-seats').value,
      workersCacheEnabled: $('est-cache').checked
    });
    state.lastEstimate = est;
    $('est-vercel').textContent = '$' + est.vercelTotal.toFixed(2) + '/mo';
    $('est-cf').textContent = '$' + est.cfTotal.toFixed(2) + '/mo';
    $('est-delta').textContent = (est.monthlyDelta >= 0 ? '~$' + est.monthlyDelta.toFixed(2) + ' lower' : '~$' + Math.abs(est.monthlyDelta).toFixed(2) + ' higher');
    $('est-detail').textContent =
      'Vercel rough breakdown: seats $' + est.vercelBreakdown.seats
      + ' + bandwidth overage $' + est.vercelBreakdown.bandwidthOverage
      + ' + function overage $' + est.vercelBreakdown.functionOverage
      + ' | Cloudflare Workers Paid rough breakdown: $5 base + '
      + est.cfBreakdown.billableRequestsM + 'M billable requests (overage $' + est.cfBreakdown.requestOverage + '). '
      + 'Rough reference estimate only — excludes KV/R2/D1, CPU duration overages, image transforms, and custom contracts.';
  }

  function downloadFile(filename, content, mime) {
    var blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 100);
  }

  function handleIncomingFiles(fileList) {
    var arr = Array.prototype.slice.call(fileList || []);
    if (!arr.length) return;
    var pending = arr.length;
    arr.forEach(function (file) {
      var reader = new FileReader();
      reader.onload = function () {
        state.files.push({ name: file.name, content: String(reader.result || '') });
        pending -= 1;
        if (pending === 0) {
          renderFilePills();
          runAudit();
        }
      };
      reader.readAsText(file);
    });
  }

  function bindTabs() {
    var btns = document.querySelectorAll('.tab-btn');
    btns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var target = btn.getAttribute('data-tab');
        btns.forEach(function (b) { b.classList.remove('active'); });
        document.querySelectorAll('.panel').forEach(function (p) { p.classList.remove('active'); });
        btn.classList.add('active');
        var panel = $('panel-' + target);
        if (panel) panel.classList.add('active');
      });
    });
  }

  function init() {
    bindTabs();
    loadProState();
    runEstimator();

    $('btn-sample').addEventListener('click', function () {
      if (state.proUnlocked) {
        state.files = SAMPLE_FILES.slice();
        $('paste-name').value = '';
        $('paste-content').value = '';
      } else {
        state.files = [];
        $('paste-name').value = SAMPLE_FILES[1].name;
        $('paste-content').value = SAMPLE_FILES[1].content;
      }
      renderFilePills();
      runAudit();
    });

    $('btn-sample-code').addEventListener('click', function () {
      state.files = [];
      $('paste-name').value = SAMPLE_FILES[2].name;
      $('paste-content').value = SAMPLE_FILES[2].content;
      renderFilePills();
      runAudit();
    });

    $('btn-run').addEventListener('click', runAudit);
    $('btn-clear').addEventListener('click', function () {
      state.files = [];
      $('paste-content').value = '';
      renderFilePills();
      $('audit-summary').innerHTML = '<p class="note">Cleared. Drop files or paste a config to scan locally.</p>';
    });

    var dz = $('dropzone');
    var fileInput = $('file-input');
    dz.addEventListener('dragover', function (e) { e.preventDefault(); dz.classList.add('drag'); });
    dz.addEventListener('dragleave', function () { dz.classList.remove('drag'); });
    dz.addEventListener('drop', function (e) {
      e.preventDefault();
      dz.classList.remove('drag');
      handleIncomingFiles(e.dataTransfer.files);
    });
    fileInput.addEventListener('change', function () {
      handleIncomingFiles(fileInput.files);
      fileInput.value = '';
    });

    ['est-req', 'est-bw', 'est-ssr', 'est-seats', 'est-cache'].forEach(function (id) {
      var el = $(id);
      if (el) el.addEventListener('input', runEstimator);
      if (el) el.addEventListener('change', runEstimator);
    });


    $('btn-export-md').addEventListener('click', function () {
      if (!state.proUnlocked) {
        $('export-msg').textContent = 'Unlock Pro (offline package) to export the complete sanitized Markdown runbook.';
        return;
      }
      if (!state.lastResult) runAudit();
      if (!state.lastResult) return;
      var md = Engine.buildMarkdownReport(state.lastResult, state.lastEstimate);
      downloadFile('vercel2cf-migration-runbook.md', md, 'text/markdown;charset=utf-8');
      $('export-msg').textContent = 'Downloaded vercel2cf-migration-runbook.md (sanitized, zero secrets).';
    });

    $('btn-export-json').addEventListener('click', function () {
      if (!state.proUnlocked) {
        $('export-msg').textContent = 'Unlock Pro (offline package) to export the JSON audit report.';
        return;
      }
      if (!state.lastResult) runAudit();
      if (!state.lastResult) return;
      downloadFile('vercel2cf-audit.json', JSON.stringify({
        audit: state.lastResult,
        roughCostEstimate: state.lastEstimate
      }, null, 2), 'application/json;charset=utf-8');
      $('export-msg').textContent = 'Downloaded vercel2cf-audit.json (sanitized, zero secrets).';
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();

;(function () {
  function renderProPurchase() {
    var cfg = window.VERCEL2CF_CONFIG || {};
    var box = document.getElementById("pro-purchase");
    if (!box) return;
    var price = cfg.proPriceLabel || ("$" + (cfg.proPriceUsd || cfg.priceUsd));
    if (!/one[ -]?time/i.test(price)) price += " one-time";
    document.getElementById("pro-purchase-price").textContent = price;
    var target = document.getElementById("pro-checkout");
    target.textContent = "";
    var url = typeof cfg.checkoutUrl === "string" ? cfg.checkoutUrl.trim() : "";
    if (url && /^https:\/\//i.test(url)) {
      var link = document.createElement("a");
      link.id = "pro-get-link";
      link.className = "btn";
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Get Pro";
      target.appendChild(link);
    } else {
      target.textContent = "Coming soon on SellApp";
    }
    if (cfg.offlinePro === true) {
      target.textContent = "You are using the Pro offline package.";
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", renderProPurchase);
  else renderProPurchase();
})();
