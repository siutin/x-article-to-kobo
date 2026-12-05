/*!
 * x-article-to-kobo — page detection.
 * Adapted from everettjf/x-article-export-pdf (MIT License).
 *
 * Finds the Article read view and article metadata. Selectors are kept in one
 * place so a future X redesign is a one-file patch.
 */
(function () {
  "use strict";

  const XATK = (window.XATK = window.XATK || {});

  const ARTICLE_READVIEW_SELECTORS = [
    '[data-testid="twitterArticleReadView"]',
    '[data-testid="twitterArticleRichText"]',
    '[data-testid="articleNoteTweet"]',
    'article [data-testid="longformRichTextComponent"]',
  ];

  const COVER_SELECTORS = [
    // X's explicit cover hook on the server-rendered article view (observed
    // Dec 2026) — authoritative, unlike the class-substring heuristic below.
    '[data-article-part="cover"] img',
    '[data-testid="article-cover-image"] img',
    '[data-testid="twitterArticleCoverImage"] img',
    'a[class*="zoom"] img',
  ];

  // New server-rendered article view (observed Dec 2026): semantic HTML inside
  // [data-article-body-html], title in h1.font-article, no data-testid hooks.
  const SEMANTIC_BODY_SELECTORS = [
    "[data-article-body-html]",
    "div.x-article-body",
  ];

  function findArticleReadView() {
    for (const sel of ARTICLE_READVIEW_SELECTORS) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function findSemanticBody() {
    for (const sel of SEMANTIC_BODY_SELECTORS) {
      const el = document.querySelector(sel);
      if (el && el.querySelector("p, h1, h2, h3, h4, h5, h6")) return el;
    }
    return null;
  }

  // Heuristic fallback: a large article element containing a Draft.js block tree.
  function findRichBlockContainer() {
    const blocks = document.querySelectorAll('[data-block="true"]');
    if (blocks.length < 3) return null;
    let node = blocks[0];
    while (node && node !== document.body) {
      if (node.tagName === "ARTICLE") return node;
      node = node.parentElement;
    }
    return null;
  }

  XATK.isArticleRoute = function isArticleRoute() {
    return /\/i\/articles?\//.test(location.pathname) ||
      /\/[^/]+\/article\/\d+/.test(location.pathname);
  };

  XATK.detect = function detect() {
    const readView = findArticleReadView();
    if (readView) {
      return {
        mode: "article",
        flavor: "draft",
        container: readView,
        title: XATK.getArticleTitle(readView),
      };
    }

    const semantic = findSemanticBody();
    if (semantic) {
      return {
        mode: "article",
        flavor: "semantic",
        container: semantic,
        title: XATK.getArticleTitle(semantic, "semantic"),
      };
    }

    const fallback = XATK.isArticleRoute() ? findRichBlockContainer() : null;
    if (fallback) {
      return {
        mode: "article",
        flavor: "draft",
        container: fallback,
        title: XATK.getArticleTitle(fallback, "draft"),
      };
    }

    return { mode: "none", container: null, title: cleanDocTitle() };
  };

  function metaContent(selector) {
    const el = document.querySelector(selector);
    const v = el && el.getAttribute("content");
    return v && v.trim() ? v.trim() : null;
  }

  // Nearest h1 that precedes `scope` in document order — the title sits
  // directly above the body. Nav/sidebar h1s also precede but the closest
  // one wins; h1s inside the body are excluded by the position check.
  function nearestPrecedingH1(scope) {
    let best = null;
    for (const h1 of document.querySelectorAll("h1")) {
      if (h1.compareDocumentPosition(scope) & Node.DOCUMENT_POSITION_FOLLOWING) {
        best = h1;
      }
    }
    return best;
  }

  XATK.getArticleTitle = function getArticleTitle(scope, flavor) {
    if (flavor === "semantic" && scope) {
      const h1 = nearestPrecedingH1(scope);
      const t = h1 && XATK.text(h1).trim();
      if (t) return t;
    } else {
      // Draft read view: dedicated testid hook first (the logged-in page has
      // no h1 at all), then an h1 inside the container.
      const root = scope || document;
      const testid = root.querySelector('[data-testid="twitter-article-title"]');
      const fromTestid = testid && XATK.text(testid).trim();
      if (fromTestid) return fromTestid;
      const h1 = root.querySelector("h1");
      const fromH1 = h1 && XATK.text(h1).trim();
      if (fromH1) return fromH1;
    }
    // Canonical meta — server-rendered regardless of body markup.
    const og = metaContent('meta[property="og:title"]');
    if (og) return og;
    return cleanDocTitle();
  };

  function cleanDocTitle() {
    // X titles look like "<title> | <name> (@handle) on X" or "<title> / X".
    return (document.title || "X Article")
      .replace(/\s*\|\s*[^|]*\(@[\w]+\)\s*(?:on|\/)\s*X:?\s*$/i, "")
      .replace(/\s*\/\s*X\s*$/i, "")
      .replace(/\s+on\s+X:?\s*$/i, "")
      .trim();
  }

  XATK.cleanDocTitle = cleanDocTitle;

  XATK.getByline = function getByline(scope) {
    const nameEl = (scope || document).querySelector('[data-testid="User-Name"]');
    if (nameEl) {
      const text = XATK.text(nameEl)
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      if (text.length) {
        return {
          name: text[0],
          handle: text.find((t) => t.startsWith("@")) || "",
        };
      }
    }
    // schema.org microdata inside the article header (logged-in view):
    // [itemprop=author] > meta[name] + meta[additionalName]
    const authorEl =
      (scope && scope.querySelector('[itemprop="author"]')) ||
      document.querySelector('[itemprop="author"]');
    if (authorEl) {
      const meta = (ip) => {
        const m = authorEl.querySelector(`meta[itemprop="${ip}"]`);
        return m && (m.getAttribute("content") || "").trim();
      };
      const name = meta("name") || "";
      let handle = meta("additionalName") || "";
      if (handle && !handle.startsWith("@")) handle = "@" + handle;
      if (name || handle) return { name, handle };
    }

    return getBylineSemantic(scope) || getBylineMeta();
  };

  // Semantic view: byline block sits near the title h1 as lines like
  // "Name\n@handle\n3 Nov\n14 min read". Pick the smallest matching container,
  // requiring the "date + read time" lines so nav profile blocks don't match.
  function getBylineSemantic(scope) {
    // The byline block lives in the same header column as the title h1, which
    // is the nearest h1 above the body container.
    const h1 = scope ? nearestPrecedingH1(scope) : document.querySelector("h1");
    const col = h1 && h1.parentElement;
    if (!col) return null;
    let best = null;
    for (const el of col.querySelectorAll("div")) {
      const lines = XATK.text(el)
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      const hi = lines.findIndex((s) => /^@[\w]+$/.test(s));
      if (hi < 0) continue;
      const looksLikeByline = lines.some((l) =>
        /\b(?:min|hr)\s+read\b|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/i.test(l)
      );
      if (!looksLikeByline) continue;
      if (!best || lines.length < best.lines.length) {
        best = { lines, hi };
      }
    }
    if (!best) return null;
    return {
      name: best.hi > 0 ? best.lines[best.hi - 1] : "",
      handle: best.lines[best.hi],
    };
  }

  // Canonical meta byline: <meta name="author"> + <meta name="twitter:creator">.
  function getBylineMeta() {
    const name = metaContent('meta[name="author"]') || "";
    const handle = metaContent('meta[name="twitter:creator"]') || "";
    if (!name && !handle) return null;
    return { name, handle };
  }

  // Publish <time datetime="..."> sits in the article header, outside the body
  // container — search the scope, its main-column ancestor, then canonical
  // meta, then the page (a logged-in page may carry unrelated <time> nodes).
  XATK.getPublishedAt = function getPublishedAt(scope) {
    const roots = [
      scope,
      scope && scope.closest ? scope.closest('article, main, [role="main"]') : null,
    ].filter(Boolean);
    for (const root of roots) {
      const time = root.querySelector && root.querySelector("time[datetime]");
      if (time) return time.getAttribute("datetime");
    }
    const meta = metaContent('meta[property="article:published_time"]');
    if (meta) return meta;
    const time = document.querySelector("time[datetime]");
    return time ? time.getAttribute("datetime") : null;
  };

  // The actual text body inside whichever outer container we detected —
  // images here are article content, images elsewhere in the container are
  // header material (cover, avatar).
  function bodyEl(scope) {
    if (!scope || !scope.querySelector) return null;
    if (scope.matches && scope.matches('[data-article-body-html]')) return scope;
    return scope.querySelector(
      '[data-testid="twitterArticleRichTextView"], [data-testid="longformRichTextComponent"], [data-article-body-html], div.x-article-body'
    );
  }

  // The cover lives in the header (outside the body container; inside the
  // read view in the logged-in draft flavor). Body images are wrapped in the
  // same zoom-link markup, so exclusion is by containment in the body.
  XATK.getCoverImage = function getCoverImage(scope) {
    const body = bodyEl(scope) || scope;
    // Search the article's main column first — on a logged-in page, sidebar
    // chrome can contain pbs.twimg.com images ahead of the real cover.
    const roots = [
      scope && scope.closest ? scope.closest('article, main, [role="main"]') : null,
      scope,
      document,
    ].filter(Boolean);
    for (const root of roots) {
      const candidates = [];
      for (const sel of COVER_SELECTORS) {
        candidates.push(...root.querySelectorAll(sel));
      }
      candidates.push(
        ...root.querySelectorAll('img[src*="pbs.twimg.com/media/"]')
      );
      for (const img of candidates) {
        if (body && body.contains(img)) continue;
        // The header also carries the author's avatar — exclude profile pics.
        if (/profile_images/.test(img.src || "")) continue;
        if (img.src) return upgradeUrl(img.src);
      }
    }
    const og = metaContent('meta[property="og:image"]');
    return og ? upgradeUrl(og) : null;
  };

  function upgradeUrl(src) {
    try {
      const u = new URL(src);
      if (/pbs\.twimg\.com\/media\//.test(u.href)) {
        u.searchParams.set("name", "orig");
      }
      return u.href;
    } catch (_) {
      return src;
    }
  }
})();
