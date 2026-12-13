/*!
 * x-article-to-kobo — content-script entry point.
 *
 * Answers probes from the popup and runs extraction on demand. Extraction may
 * scroll-sweep the page to defeat X's virtualization before responding.
 */
(function () {
  "use strict";

  const XATK = (window.XATK = window.XATK || {});

  function handleProbe() {
    const detection = XATK.detect();
    const byline = XATK.getByline(detection.container) || XATK.getByline(null);
    return {
      ok: true,
      mode: detection.mode,
      articleRoute: XATK.isArticleRoute(),
      title: detection.title || XATK.cleanDocTitle(),
      byline,
      url: location.href,
    };
  }

  async function handleExtract() {
    const detection = XATK.detect();
    if (detection.mode !== "article") {
      return { ok: false, error: "no-article" };
    }

    let segments;
    try {
      segments = await XATK.extractComplete(detection);
    } catch (err) {
      XATK.log("complete extraction failed; using current page", err);
      segments = XATK.extract(detection);
    }
    if (!segments.length) {
      return { ok: false, error: "empty" };
    }

    const coverUrl = XATK.getCoverImage(detection.container);
    if (coverUrl) {
      // The cover sits inside the read view on the draft flavor, so the body
      // walk can pick it up as a leading image segment — drop the duplicate.
      segments = segments.filter(
        (s) => !(s.type === "image" && s.src && s.src.split("?")[0] === coverUrl.split("?")[0])
      );
    }

    // Thin/gated page: the shell detected fine but only teaser text survived
    // the gate. Refuse the export so no near-empty book is produced.
    const assessment = XATK.assessContent(segments, detection.container);
    if (!assessment.ok) {
      XATK.log("minimum-content check rejected export", assessment);
      return { ok: false, error: "thin-content" };
    }

    return {
      ok: true,
      article: {
        title: detection.title || XATK.cleanDocTitle(),
        url: location.href,
        byline: XATK.getByline(detection.container) || XATK.getByline(null),
        publishedAt: XATK.getPublishedAt(detection.container),
        coverUrl,
        segments,
      },
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return;

    if (message.type === "XATK_PROBE") {
      sendResponse(handleProbe());
      return; // synchronous
    }

    if (message.type === "XATK_EXTRACT") {
      handleExtract()
        .then(sendResponse)
        .catch((err) => {
          XATK.log("extraction failed", err);
          sendResponse({ ok: false, error: "exception", detail: String(err) });
        });
      return true; // async response
    }
  });

  // x.com is an SPA — navigation between pages doesn't reload the tab, so we
  // poll for URL/state changes and keep the action tooltip + badge current.
  let lastState = null;
  function reportState() {
    const detection = XATK.detect();
    const state = {
      href: location.href,
      mode: detection.mode,
      title: detection.title || XATK.cleanDocTitle(),
    };
    const key = `${state.href}|${state.mode}|${state.title}`;
    if (key === lastState) return;
    lastState = key;
    chrome.runtime
      .sendMessage({ type: "XATK_PAGE_STATE", mode: state.mode, title: state.title })
      .catch(() => {});
  }
  reportState();
  setInterval(reportState, 1500);
  // Hidden-tab timers are throttled; refresh immediately on return.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) reportState();
  });
  window.addEventListener("focus", reportState);

  XATK.log("content modules ready");
})();
