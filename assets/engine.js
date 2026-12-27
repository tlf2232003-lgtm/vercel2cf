(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.Vercel2CFEngine = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function sanitizeText(raw) {
    if (!raw) return { text: '', redactedCount: 0 };
    var count = 0;
    var text = String(raw);
    var patterns = [
      /\b(?:sk|pk)_(?:live|test)_[A-Za-z0-9_-]{8,}\b/g,
      /\bsk-[A-Za-z0-9_-]{16,}\b/g,
      /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
      /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{12,}\b/g,
      /\bvercel_[A-Za-z0-9_-]{10,}\b/gi,
      /\bAKIA[0-9A-Z]{16}\b/g,
      /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s"'`]+/gi
    ];
    patterns.forEach(function (re) {
      text = text.replace(re, function () {
        count += 1;
        return '[REDACTED]';
      });
    });
    return { text: text, redactedCount: count };
  }

  function extractEnvKeys(raw) {
    if (!raw) return { keys: [], strippedValues: 0 };
    var keys = [];
    var seen = Object.create(null);
    var strippedValues = 0;
    String(raw).split(/\r?\n/).forEach(function (line) {
      var trimmed = line.trim();
      if (!trimmed || trimmed.charAt(0) === '#') return;
      var m = trimmed.match(/^(?:export\s+)?([A-Z][A-Z0-9_]{1,63})\s*=\s*(.*)$/);
      if (m) {
        var key = m[1];
        var val = (m[2] || '').trim();
        if (val && !/^["']?(?:your_|placeholder|changeme|example|<.*>)?["']?$/i.test(val)) {
          strippedValues += 1;
        }
        if (!seen[key]) {
          seen[key] = true;
          keys.push(key);
        }
      }
    });
    return { keys: keys, strippedValues: strippedValues };
  }

  function safeJsonParse(raw) {
    if (!raw || !String(raw).trim()) return null;
    try {
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  function detectFramework(pkg, combinedText) {
    var deps = Object.assign({}, (pkg && pkg.dependencies) || {}, (pkg && pkg.devDependencies) || {});
    if (deps.next || /next\.config/i.test(combinedText)) return 'Next.js';
    if (deps.astro) return 'Astro';
    if (deps.nuxt) return 'Nuxt';
    if (deps['@sveltejs/kit']) return 'SvelteKit';
    if (deps['@tanstack/react-start'] || deps['@tanstack/start']) return 'TanStack Start';
    if (deps['@react-router/dev'] || deps['react-router']) return 'React Router';
    return 'Static / SPA / Custom';
  }

  function analyzeFiles(files) {
    var list = Array.isArray(files) ? files : [];
    var findings = [];
    var envKeys = [];
    var envSeen = Object.create(null);
    var redactedTotal = 0;
    var strippedEnvValues = 0;
    var pkgObj = null;
    var vercelObj = null;
    var combinedParts = [];

    function addFinding(sev, id, title, file, detail, action) {
      findings.push({
        severity: sev,
        id: id,
        title: title,
        file: file || 'project',
        detail: detail,
        action: action
      });
    }

    list.forEach(function (item) {
      var name = String(item.name || 'pasted-file');
      var lower = name.toLowerCase();
      var raw = String(item.content || '');

      if (/\.env(?:\.|$)/i.test(lower) || lower.indexOf('env.example') !== -1) {
        var envRes = extractEnvKeys(raw);
        strippedEnvValues += envRes.strippedValues;
        envRes.keys.forEach(function (k) {
          if (!envSeen[k]) {
            envSeen[k] = true;
            envKeys.push(k);
          }
        });
        if (envRes.strippedValues > 0) {
          addFinding(
            'warning',
            'env-values-stripped',
            'Non-empty values detected in env file (masked locally)',
            name,
            'Found ' + envRes.strippedValues + ' non-placeholder value(s). Raw values are never shown or exported.',
            'Use .env.example key names only, and set real secrets via `wrangler secret put <KEY>` or the Cloudflare dashboard.'
          );
        }
        return;
      }

      var san = sanitizeText(raw);
      redactedTotal += san.redactedCount;
      var text = san.text;
      combinedParts.push(text);

      if (lower.endsWith('package.json')) {
        var parsedPkg = safeJsonParse(text);
        if (parsedPkg) pkgObj = parsedPkg;
      }
      if (lower.endsWith('vercel.json')) {
        var parsedVercel = safeJsonParse(text);
        if (parsedVercel) vercelObj = parsedVercel;
      }

      if (/\bexport\s+const\s+runtime\s*=\s*['"]edge['"]/i.test(text) || /\bruntime\s*:\s*['"]edge['"]/i.test(text)) {
        addFinding(
          'blocker',
          'edge-runtime',
          'Next.js Edge Runtime (`runtime = "edge"`) is unsupported by OpenNext Cloudflare',
          name,
          'OpenNext for Cloudflare does not currently support `export const runtime = "edge";` route handlers or pages.',
          'Remove `export const runtime = "edge"` (or switch to Node.js runtime) before running `npx @opennextjs/cloudflare migrate`.'
        );
      }

      var nativeMods = ['sharp', 'canvas', 'better-sqlite3', 'bcrypt', 'puppeteer', 'playwright', 'sqlite3', 'node-gyp'];
      nativeMods.forEach(function (mod) {
        var re = new RegExp('["\']' + mod.replace(/[-/]/g, '\\$&') + '["\']', 'i');
        if (re.test(text)) {
          addFinding(
            'blocker',
            'native-module-' + mod,
            'Native Node.js module `' + mod + '` is incompatible with Cloudflare Workers',
            name,
            'Workers runs on V8 isolates with `nodejs_compat`, not a Linux container with native C++/N-API binaries.',
            mod === 'sharp'
              ? 'Use Cloudflare Images or a custom Next.js image loader instead of local `sharp`.'
              : 'Replace `' + mod + '` with a pure-JS/WebCrypto/WASM alternative or offload to an external service.'
          );
        }
      });

      if (/\bfs\.(?:writeFile|writeFileSync|appendFile|appendFileSync|mkdir|mkdirSync|createWriteStream)\b/.test(text)) {
        addFinding(
          'blocker',
          'fs-write',
          'Runtime filesystem writes (`fs.writeFile*` / `fs.mkdir*`) will fail on Workers',
          name,
          'Cloudflare Workers does not provide a writable persistent local filesystem at runtime.',
          'Move runtime writes to Cloudflare R2 (object storage), Workers KV, or D1.'
        );
      }

      if (/\/_vercel\/(?:image|insights)/i.test(text) || /@vercel\/(?:analytics|speed-insights)/i.test(text)) {
        addFinding(
          'warning',
          'vercel-internal-paths',
          'Vercel-only paths (`/_vercel/image`, `/_vercel/insights`) or analytics packages detected',
          name,
          'Requests to `/_vercel/image` and `/_vercel/insights` return HTTP 404 once hosted off Vercel.',
          'Switch image optimization to Cloudflare Images / custom loader and replace analytics with Cloudflare Web Analytics or remove the packages.'
        );
      }

      var vercelPkgs = [
        { pkg: '@vercel/kv', cf: 'Cloudflare Workers KV' },
        { pkg: '@vercel/blob', cf: 'Cloudflare R2' },
        { pkg: '@vercel/postgres', cf: 'Cloudflare D1 or Hyperdrive + Postgres' },
        { pkg: '@vercel/edge-config', cf: 'Cloudflare Workers KV' }
      ];
      vercelPkgs.forEach(function (vp) {
        if (text.indexOf(vp.pkg) !== -1) {
          addFinding(
            'warning',
            'vercel-sdk-' + vp.pkg.replace(/[^a-z0-9]/gi, '-'),
            'Vercel-specific SDK `' + vp.pkg + '` detected',
            name,
            'Tightly coupled to Vercel managed storage/config bindings.',
            'Plan migration to ' + vp.cf + ' and bind it in `wrangler.jsonc`.'
          );
        }
      });

      if (/images\s*:\s*\{[\s\S]{0,200}(?:domains|remotePatterns|formats)/i.test(text) && !/unoptimized\s*:\s*true/i.test(text)) {
        addFinding(
          'info',
          'next-image-loader',
          'Next.js Image Optimization config found without `unoptimized: true`',
          name,
          'Vercel automatically handles `/_next/image` optimization; on Cloudflare Workers you must configure a custom loader or Cloudflare Images.',
          'Configure Cloudflare Images binding (`IMAGES`) with OpenNext or set `images: { unoptimized: true }` while testing.'
        );
      }
    });

    if (vercelObj) {
      if (Array.isArray(vercelObj.crons) && vercelObj.crons.length > 0) {
        addFinding(
          'warning',
          'vercel-crons',
          vercelObj.crons.length + ' Vercel Cron job(s) in `vercel.json`',
          'vercel.json',
          'Vercel Crons call HTTP routes on a schedule; Workers uses `triggers.crons` + a `scheduled()` handler.',
          'Add `triggers.crons` to `wrangler.jsonc` and route scheduled jobs cleanly.'
        );
      }
      if (Array.isArray(vercelObj.redirects) && vercelObj.redirects.length > 0) {
        addFinding(
          'info',
          'vercel-redirects',
          vercelObj.redirects.length + ' redirect rule(s) in `vercel.json`',
          'vercel.json',
          'Vercel redirects are not read by Cloudflare Workers automatically.',
          'Review the generated starter `_redirects` file below (static assets) or migrate dynamic rules to Worker/framework middleware.'
        );
      }
      if (Array.isArray(vercelObj.rewrites) && vercelObj.rewrites.length > 0) {
        addFinding(
          'warning',
          'vercel-rewrites',
          vercelObj.rewrites.length + ' rewrite rule(s) in `vercel.json`',
          'vercel.json',
          'External proxy rewrites in `vercel.json` require Worker fetch proxying or framework middleware on Cloudflare.',
          'Verify each rewrite destination and port external proxies into your Worker or Next.js middleware.'
        );
      }
      if (Array.isArray(vercelObj.headers) && vercelObj.headers.length > 0) {
        addFinding(
          'info',
          'vercel-headers',
          vercelObj.headers.length + ' custom header rule(s) in `vercel.json`',
          'vercel.json',
          'Custom HTTP headers must be moved to `_headers` (for static assets) or Worker responses.',
          'Review the generated starter `_headers` template below.'
        );
      }
      if (vercelObj.functions && Object.keys(vercelObj.functions).length > 0) {
        addFinding(
          'warning',
          'vercel-functions-config',
          'Per-route `functions` memory/duration overrides in `vercel.json`',
          'vercel.json',
          'Workers bills on CPU time rather than wall-clock idle time; SSR apps generally require the Workers Paid plan (Free plan caps CPU at 10ms/request).',
          'Budget for Workers Paid ($5/mo base) and verify heavy routes stay within CPU limits.'
        );
      }
    }

    var combinedText = combinedParts.join('\n');
    var framework = detectFramework(pkgObj, combinedText);

    addFinding(
      'info',
      'static-cache-default',
      'Workers Static Assets default to `Cache-Control: max-age=0, must-revalidate`',
      'Cloudflare Workers',
      'Unless overridden in `_headers`, immutable hashed static assets re-validate on every request; also note that enabling Workers Cache counts static asset requests as billable requests.',
      'Add explicit immutable cache headers for hashed assets (e.g., `/_next/static/*` or `/assets/*`) in `_headers`, and verify whether Workers Cache is needed.'
    );

    if (framework === 'Next.js') {
      addFinding(
        'info',
        'ssr-paid-plan',
        'SSR Next.js apps typically require Cloudflare Workers Paid plan',
        'Cloudflare Workers',
        'Workers Free is capped at 10ms CPU per request, which is usually exceeded by Next.js SSR rendering.',
        'Start with the official free CLI `npx @opennextjs/cloudflare migrate` and test on Workers Paid ($5/mo base) before production cutover.'
      );
    }

    var projectName = (pkgObj && pkgObj.name ? String(pkgObj.name) : 'my-migrated-app')
      .toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '') || 'my-migrated-app';

    var starter = generateStarterConfigs({
      projectName: projectName,
      framework: framework,
      vercelObj: vercelObj,
      envKeys: envKeys,
      findings: findings
    });

    var counts = { blocker: 0, warning: 0, info: 0 };
    findings.forEach(function (f) {
      if (counts[f.severity] !== undefined) counts[f.severity] += 1;
    });

    return {
      framework: framework,
      projectName: projectName,
      fileCount: list.length,
      counts: counts,
      findings: findings,
      envKeys: envKeys,
      redactedTotal: redactedTotal,
      strippedEnvValues: strippedEnvValues,
      starter: starter
    };
  }

  function generateStarterConfigs(ctx) {
    var isNext = ctx.framework === 'Next.js';
    var wrangler = {
      '$schema': 'node_modules/wrangler/config-schema.json',
      name: ctx.projectName,
      compatibility_date: '2026-12-01',
      compatibility_flags: ['nodejs_compat'],
      assets: {
        directory: isNext ? '.open-next/assets' : './dist',
        binding: 'ASSETS'
      }
    };
    if (isNext) {
      wrangler.main = '.open-next/worker.js';
    }
    if (ctx.vercelObj && Array.isArray(ctx.vercelObj.crons) && ctx.vercelObj.crons.length > 0) {
      wrangler.triggers = {
        crons: ctx.vercelObj.crons.map(function (c) { return c.schedule || '0 * * * *'; })
      };
    }

    var wranglerText = '// Starter wrangler.jsonc — review and refine with official Cloudflare docs\n'
      + (isNext ? '// Tip: run `npx @opennextjs/cloudflare migrate` for official OpenNext scaffolding\n' : '')
      + JSON.stringify(wrangler, null, 2);

    var headerLines = [
      '# Starter _headers for Cloudflare Workers Static Assets',
      '# Default Workers Static Assets use max-age=0, must-revalidate if omitted.',
      isNext ? '/_next/static/*' : '/assets/*',
      '  Cache-Control: public, max-age=31536000, immutable',
      ''
    ];
    if (ctx.vercelObj && Array.isArray(ctx.vercelObj.headers)) {
      ctx.vercelObj.headers.forEach(function (rule) {
        if (!rule || !rule.source || !Array.isArray(rule.headers)) return;
        headerLines.push(String(rule.source));
        rule.headers.forEach(function (h) {
          if (h && h.key && h.value !== undefined) {
            headerLines.push('  ' + h.key + ': ' + h.value);
          }
        });
        headerLines.push('');
      });
    }

    var redirectLines = ['# Starter _redirects (review dynamic/regex rules manually)'];
    if (ctx.vercelObj && Array.isArray(ctx.vercelObj.redirects) && ctx.vercelObj.redirects.length > 0) {
      ctx.vercelObj.redirects.forEach(function (r) {
        if (!r || !r.source || !r.destination) return;
        var code = r.statusCode || (r.permanent === false ? 302 : 301);
        redirectLines.push(r.source + ' ' + r.destination + ' ' + code);
      });
    } else {
      redirectLines.push('# /old-path /new-path 301');
    }

    var checklist = [
      'Run the official free Cloudflare migration guide or `npx @opennextjs/cloudflare migrate` on a staging branch first.',
      'Re-enter all ' + (ctx.envKeys.length > 0 ? ctx.envKeys.length + ' detected ' : '') + 'environment keys via `wrangler secret put <KEY>` (never commit raw `.env` values).',
      'Lower DNS TTL (e.g., to 60–300s) 24 hours before production cutover and verify SSL/TLS mode.',
      'Update external webhook endpoints (Stripe, Clerk, GitHub, Auth callbacks) to the new staging/production domain.',
      'Check `/robots.txt`, `sitemap.xml`, canonical tags, and any `/_vercel/*` references so nothing returns 404.',
      'Verify static asset `Cache-Control` headers and confirm whether Workers Cache is off (to avoid billing static asset requests).'
    ];

    return {
      wranglerJsonc: wranglerText,
      headersFile: headerLines.join('\n').trim(),
      redirectsFile: redirectLines.join('\n').trim(),
      checklist: checklist
    };
  }

  function estimateCosts(input) {
    var reqM = Math.max(0, Number(input.monthlyRequestsM) || 0);
    var bwGb = Math.max(0, Number(input.bandwidthGb) || 0);
    var ssrPct = Math.min(100, Math.max(0, Number(input.ssrSharePct) || 0)) / 100;
    var seats = Math.max(1, Math.round(Number(input.teamSeats) || 1));
    var workersCache = Boolean(input.workersCacheEnabled);

    var vercelSeatsCost = seats * 20;
    var vercelBwOverage = Math.max(0, bwGb - 1000) * 0.15;
    var vercelFuncReqM = reqM * ssrPct;
    var vercelFuncOverage = Math.max(0, vercelFuncReqM - 1) * 0.60;
    var vercelTotal = vercelSeatsCost + vercelBwOverage + vercelFuncOverage;

    var cfBase = 5;
    var cfBillableReqM = workersCache ? reqM : (reqM * ssrPct);
    var cfReqOverage = Math.max(0, cfBillableReqM - 10) * 0.30;
    var cfTotal = cfBase + cfReqOverage;

    return {
      vercelTotal: Number(vercelTotal.toFixed(2)),
      vercelBreakdown: {
        seats: Number(vercelSeatsCost.toFixed(2)),
        bandwidthOverage: Number(vercelBwOverage.toFixed(2)),
        functionOverage: Number(vercelFuncOverage.toFixed(2))
      },
      cfTotal: Number(cfTotal.toFixed(2)),
      cfBreakdown: {
        basePaidPlan: cfBase,
        billableRequestsM: Number(cfBillableReqM.toFixed(2)),
        requestOverage: Number(cfReqOverage.toFixed(2)),
        egressCost: 0
      },
      monthlyDelta: Number((vercelTotal - cfTotal).toFixed(2))
    };
  }

  function buildMarkdownReport(res, est) {
    var lines = [
      '# Vercel2CF Offline Pre-Migration Audit Report',
      '',
      '- **Detected Framework**: ' + res.framework,
      '- **Project Name**: `' + res.projectName + '`',
      '- **Files Audited**: ' + res.fileCount,
      '- **Findings**: ' + res.counts.blocker + ' blocker(s), ' + res.counts.warning + ' warning(s), ' + res.counts.info + ' info note(s)',
      '- **Env Key Names Detected**: ' + (res.envKeys.length ? res.envKeys.join(', ') : 'None (paste `.env.example` key names)'),
      '- **Official Free Paths**: [Cloudflare Vercel-to-Workers Guide](https://developers.cloudflare.com/workers/static-assets/migration-guides/vercel-to-workers/) · [OpenNext Cloudflare](https://opennext.js.org/cloudflare/get-started) (`npx @opennextjs/cloudflare migrate`)',
      '',
      '## Findings',
      ''
    ];
    res.findings.forEach(function (f) {
      lines.push('- **[' + f.severity.toUpperCase() + ']** `' + f.file + '` — ' + f.title + ': ' + f.detail + ' *Action:* ' + f.action);
    });
    if (est) {
      lines.push('', '## Rough Editable Monthly Cost Estimate (Reference Only)', '');
      lines.push('- Estimated Vercel Pro rough total: **$' + est.vercelTotal + '/mo**');
      lines.push('- Estimated Cloudflare Workers Paid rough total: **$' + est.cfTotal + '/mo** (billable requests: ' + est.cfBreakdown.billableRequestsM + 'M)');
      lines.push('- *Disclaimer: Rough reference estimate only; excludes custom add-ons, KV/R2/D1 usage, CPU duration overages, and enterprise discounts.*');
    }
    lines.push('', '## Pre-Migration Checklist', '');
    res.starter.checklist.forEach(function (c) {
      lines.push('- [ ] ' + c);
    });
    lines.push('', '## Starter `wrangler.jsonc`', '', '```jsonc', res.starter.wranglerJsonc, '```');
    lines.push('', '## Starter `_headers`', '', '```text', res.starter.headersFile, '```');
    lines.push('', '## Starter `_redirects`', '', '```text', res.starter.redirectsFile, '```');
    return lines.join('\n');
  }

  return {
    sanitizeText: sanitizeText,
    extractEnvKeys: extractEnvKeys,
    analyzeFiles: analyzeFiles,
    estimateCosts: estimateCosts,
    buildMarkdownReport: buildMarkdownReport
  };
}));
