import React, { useEffect, useState } from "react";

const API_URL = (import.meta.env.VITE_API_URL || window.location.origin).replace(/\/$/, "");

export default function App() {
  const [page, setPage] = useState("home");
  const [createType, setCreateType] = useState("file");
  const [files, setFiles] = useState([]);
  const [dashboard, setDashboard] = useState(null);
  const [result, setResult] = useState(null);
  const [query, setQuery] = useState("");
  const [fileType, setFileType] = useState("");
  const [category, setCategory] = useState("");
  const [collection, setCollection] = useState("");
  const [sort, setSort] = useState("newest");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState("login");
  const [editFile, setEditFile] = useState(null);
  const [session, setSession] = useState(localStorage.getItem("QR_CAPSULE_SESSION"));
  const [theme, setTheme] = useState(localStorage.getItem("QR_CAPSULE_THEME") || "midnight");
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(false);
  const [sharingStatus, setSharingStatus] = useState("public");
  const [aiResult, setAiResult] = useState(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiFile, setAiFile] = useState(null);
  const [aiChatMessage, setAiChatMessage] = useState("");
  const [aiChatAnswer, setAiChatAnswer] = useState("");
  const [aiLanguage, setAiLanguage] = useState("Hindi");
  const [aiPageRange, setAiPageRange] = useState("");
  const [aiStudio, setAiStudio] = useState(null);
  const [aiStudioLoading, setAiStudioLoading] = useState(false);
  const [aiSearchResults, setAiSearchResults] = useState(null);
  const [aiSearchLoading, setAiSearchLoading] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState([]);
  const [uploadProgress, setUploadProgress] = useState(0);

  const headers = () => session ? { "X-Session-Token": session } : {};

  async function api(path, options = {}) {
    const response = await fetch(API_URL + path, {
      ...options,
      headers: { ...headers(), ...(options.headers || {}) },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || "Request failed");
    return data;
  }

  function uploadWithProgress(form) {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open("POST", API_URL + "/upload-file");
      if (session) request.setRequestHeader("X-Session-Token", session);
      request.upload.onprogress = (event) => {
        if (event.lengthComputable) {
          setUploadProgress(Math.round((event.loaded / event.total) * 100));
        }
      };
      request.onload = () => {
        let data = {};
        try { data = JSON.parse(request.responseText); } catch {}
        if (request.status >= 200 && request.status < 300) resolve(data);
        else reject(new Error(data.detail || "Upload failed"));
      };
      request.onerror = () => reject(new Error("Network error while uploading"));
      request.send(form);
    });
  }

  async function loadFiles() {
    const params = new URLSearchParams({ q: query, file_type: fileType, category, sort });
    try {
      const data = await api(`/capsules/search?${params}`);
      let next = data.files;
      if (collection) next = next.filter((file) => file.collection === collection);
      if (favoritesOnly) next = next.filter((file) => file.favorite);
      setFiles(next);
    } catch (error) {
      setNotifications((items) => [{ id: Date.now(), text: error.message, kind: "error" }, ...items]);
    }
  }

  async function loadDashboard() {
    if (!session) return;
    try {
      setDashboard(await api("/dashboard"));
    } catch (error) {
      setNotifications((items) => [{ id: Date.now(), text: error.message, kind: "error" }, ...items]);
    }
  }

  async function loadAiStudio() {
    if (!session) return;
    setAiStudioLoading(true);
    try {
      setAiStudio(await api("/ai/workspace/analyze"));
    } catch (error) {
      setNotifications((items) => [{ id: Date.now(), text: error.message, kind: "error" }, ...items]);
    } finally {
      setAiStudioLoading(false);
    }
  }

  async function runAiSearch() {
    if (!query.trim()) {
      setAiSearchResults(null);
      loadFiles();
      return;
    }
    setAiSearchLoading(true);
    try {
      setAiSearchResults(await api(`/ai/search?q=${encodeURIComponent(query)}`));
    } catch (error) {
      setNotifications((items) => [{ id: Date.now(), text: error.message, kind: "error" }, ...items]);
    } finally {
      setAiSearchLoading(false);
    }
  }

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("QR_CAPSULE_THEME", theme);
  }, [theme]);

  useEffect(() => {
    if (page === "uploads" || page === "collections") loadFiles();
    if (page === "dashboard") loadDashboard();
    if (page === "ai") loadAiStudio();
  }, [page, query, fileType, category, collection, sort, favoritesOnly, session]);

  async function createCapsule(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    setLoading(true);
    const form = new FormData(formElement);
    const submitter = event.nativeEvent.submitter;
    if (submitter) submitter.disabled = true;
    setUploadProgress(0);
    try {
      let data;
      if (createType === "file") {
        data = await uploadWithProgress(form);
      } else if (createType === "text") {
        data = await api("/upload-text", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(Object.fromEntries(form)),
        });
      } else {
        data = await api("/create-link", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(Object.fromEntries(form)),
        });
      }
      setResult(data.capsules?.[0] ? data.capsules[0] : data);
      formElement.reset();
      setSelectedFiles([]);
      setSharingStatus("public");
      setNotifications((items) => [{ id: Date.now(), text: "Capsule created successfully", kind: "success" }, ...items]);
    } catch (error) {
      setNotifications((items) => [{ id: Date.now(), text: error.message, kind: "error" }, ...items]);
    } finally {
      setLoading(false);
      setUploadProgress(0);
      if (submitter) submitter.disabled = false;
    }
  }

  async function deleteFile(filename) {
    if (!confirm("Permanently delete this capsule and QR code?")) return;
    try {
      await api(`/delete-file/${encodeURIComponent(filename)}`, { method: "DELETE" });
      loadFiles();
      setNotifications((items) => [{ id: Date.now(), text: "Capsule deleted", kind: "success" }, ...items]);
    } catch (error) {
      setNotifications((items) => [{ id: Date.now(), text: error.message, kind: "error" }, ...items]);
    }
  }

  async function regenerate(filename) {
    try {
      await api(`/generate-file-qr/${encodeURIComponent(filename)}`, { method: "POST" });
      loadFiles();
    } catch (error) {
      setNotifications((items) => [{ id: Date.now(), text: error.message, kind: "error" }, ...items]);
    }
  }

  async function improveWithAI(event) {
    const form = event.currentTarget.form;
    const formData = new FormData(form);
    setAiLoading(true);
    try {
      const text = createType === "text"
        ? String(formData.get("text") || "")
        : `${formData.get("title") || ""}\n${formData.get("description") || ""}\n${formData.get("tags") || ""}`;
      const result = await api("/ai/suggest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: formData.get("title"), text }),
      });
      setAiResult(result);
      if (result.title) form.querySelector('[name="title"]').value = result.title;
      if (result.description) form.querySelector('[name="description"]').value = result.description;
      if (createType !== "text" && result.tags?.length) form.querySelector('[name="tags"]').value = result.tags.join(", ");
      if (result.collection) form.querySelector('[name="collection"]').value = result.collection;
    } catch (error) {
      setNotifications((items) => [{ id: Date.now(), text: error.message, kind: "error" }, ...items]);
    } finally {
      setAiLoading(false);
    }
  }

  async function analyzeCapsule(file, action = "analyze") {
    setAiFile(file);
    setAiChatAnswer("");
    try {
      if (action === "summarize" || action === "translate") {
        const data = await api(`/capsules/${encodeURIComponent(file.filename)}/ai/action`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, language: aiLanguage, pageRange: aiPageRange }),
        });
        const scope = data.pageRange ? ` · Pages ${data.pageRange}` : "";
        setAiChatAnswer(action === "translate" ? `Translation (${data.language}${scope})\n\n${data.output}` : `${data.output}${scope ? `\n\nScope: Pages ${data.pageRange}` : ""}`);
      } else if (["keypoints", "highlight", "simplify"].includes(action)) {
        const data = await api(`/capsules/${encodeURIComponent(file.filename)}/ai/action`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, language: aiLanguage, pageRange: aiPageRange }),
        });
        const titles = { keypoints: "Key points", highlight: "Important highlights", simplify: "Simplified explanation" };
        setAiChatAnswer(`${titles[action]}${data.pageRange ? ` · Pages ${data.pageRange}` : ""}\n\n${data.output}`);
      } else if (action === "ocr") {
        setAiChatAnswer((await api(`/capsules/${encodeURIComponent(file.filename)}/ai/ocr`, { method: "POST" })).text);
      } else if (action === "recommend") {
        const data = await api(`/capsules/${encodeURIComponent(file.filename)}/ai/recommendations`);
        setAiChatAnswer(data.recommendations.map((item) => item.capsule.title).join("\n") || "No related capsules found.");
      } else {
        const data = await api(`/capsules/${encodeURIComponent(file.filename)}/ai/analyze`, { method: "POST" });
        setAiChatAnswer(`${data.summary}\n\nTags: ${(data.tags || []).join(", ")}\nCollection: ${data.collection}\nSafety: ${data.moderation?.risk || "unknown"} risk`);
      }
    } catch (error) {
      setAiChatAnswer(error.message);
    }
  }

  async function chatWithCapsule(event) {
    event.preventDefault();
    if (!aiFile || !aiChatMessage.trim()) return;
    try {
      const data = await api(`/capsules/${encodeURIComponent(aiFile.filename)}/ai/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: aiChatMessage, pageRange: aiPageRange }),
      });
      setAiChatAnswer(data.answer);
      setAiChatMessage("");
    } catch (error) {
      setAiChatAnswer(error.message);
    }
  }

  async function toggleFavorite(file) {
    try {
      await api(`/capsules/${encodeURIComponent(file.filename)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ favorite: !file.favorite }),
      });
      loadFiles();
    } catch (error) {
      setNotifications((items) => [{ id: Date.now(), text: error.message, kind: "error" }, ...items]);
    }
  }

  async function authenticate(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const data = await api(`/auth/${authMode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(form)),
      });
      if (data.recoveryCode) {
        window.prompt("Save this account recovery code securely:", data.recoveryCode);
      }
      localStorage.setItem("QR_CAPSULE_SESSION", data.sessionToken);
      setSession(data.sessionToken);
      setAuthOpen(false);
    } catch (error) {
      setNotifications((items) => [{ id: Date.now(), text: error.message, kind: "error" }, ...items]);
    }
  }

  async function setupRecoveryCode() {
    try {
      const data = await api("/auth/recovery/setup", { method: "POST" });
      window.prompt("Save this account recovery code securely:", data.recoveryCode);
      setNotifications((items) => [{ id: Date.now(), text: "Recovery code replaced successfully", kind: "success" }, ...items]);
    } catch (error) {
      setNotifications((items) => [{ id: Date.now(), text: error.message, kind: "error" }, ...items]);
    }
  }

  function logout() {
    localStorage.removeItem("QR_CAPSULE_SESSION");
    setSession(null);
    setPage("home");
  }

  async function saveEdit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payload = Object.fromEntries(form);
    payload.tags = String(payload.tags || "").split(",").map((tag) => tag.trim()).filter(Boolean);
    payload.favorite = editFile.favorite;
    payload.qrSettings = {
      foreground: payload.foreground,
      background: payload.background,
      size: Number(payload.qrSize),
    };
    delete payload.foreground;
    delete payload.background;
    delete payload.qrSize;
    try {
      await api(`/capsules/${encodeURIComponent(editFile.filename)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      setEditFile(null);
      loadFiles();
    } catch (error) {
      setNotifications((items) => [{ id: Date.now(), text: error.message, kind: "error" }, ...items]);
    }
  }

  const collections = [...new Set(files.map((file) => file.collection).filter(Boolean))];

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <button className="brand" onClick={() => setPage("home")}><span className="brand-mark">QR</span><span>CAPSULE</span></button>
        <nav>
          <button className={page === "home" ? "active" : ""} onClick={() => setPage("home")}><span>⌂</span> Create</button>
          {session && <button className={page === "dashboard" ? "active" : ""} onClick={() => setPage("dashboard")}><span>▦</span> Dashboard</button>}
          {session && <button className={page === "ai" ? "active" : ""} onClick={() => setPage("ai")}><span>✦</span> AI Studio</button>}
          <button className={page === "uploads" ? "active" : ""} onClick={() => setPage("uploads")}><span>▤</span> My Capsules</button>
          <button className={page === "collections" ? "active" : ""} onClick={() => setPage("collections")}><span>◇</span> Collections</button>
        </nav>
        <div className="sidebar-bottom">
          <button className="theme-button" onClick={() => setTheme(theme === "midnight" ? "light" : "midnight")}>
            {theme === "midnight" ? "☀" : "☾"} <span>{theme === "midnight" ? "Light mode" : "Dark mode"}</span>
          </button>
          {session ? (
            <>
              <button className="account-button" onClick={setupRecoveryCode}>⚿ Recovery code</button>
              <button className="account-button" onClick={logout}>↪ Logout</button>
            </>
          ) : <button className="account-button" onClick={() => setAuthOpen(true)}>↗ Sign in</button>}
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div>
            <p className="eyebrow">QR CAPSULE</p>
            <h1>{page === "home" ? "Create a capsule" : page === "dashboard" ? "Performance overview" : page === "ai" ? "AI workspace" : page === "collections" ? "Your collections" : "My capsules"}</h1>
          </div>
          <div className="top-actions">
            {notifications.length > 0 && <button className="icon-button" title="Notifications" onClick={() => setNotifications([])}>🔔<b>{notifications.length}</b></button>}
            {session && <span className="avatar">C</span>}
          </div>
        </header>

        {notifications.map((item) => <button key={item.id} className={`toast ${item.kind}`} onClick={() => setNotifications((items) => items.filter((notice) => notice.id !== item.id))}>{item.text} ×</button>)}

        {page === "home" && (
          <section className="creator-layout">
            <div className="creator-card">
              <div className="type-tabs">
                <button className={createType === "file" ? "active" : ""} onClick={() => setCreateType("file")}>📄 File</button>
                <button className={createType === "text" ? "active" : ""} onClick={() => setCreateType("text")}>Aa Text</button>
                <button className={createType === "link" ? "active" : ""} onClick={() => setCreateType("link")}>↗ Link</button>
              </div>
              <form className="capsule-form" onSubmit={createCapsule}>
                {createType === "file" && <label className="upload-drop"><span>Upload files</span><small>PDF, images, videos, documents, or archives — select up to 20</small><input type="file" name="files" multiple required onChange={(event) => setSelectedFiles(Array.from(event.target.files || []))} />{selectedFiles.length > 0 && <small>{selectedFiles.length} file{selectedFiles.length === 1 ? "" : "s"} selected: {selectedFiles.map((file) => file.name).join(", ")}</small>}</label>}
                {createType === "text" && <label>Text content<textarea name="text" required rows="7" placeholder="Write something to share..." /></label>}
                {createType === "link" && <label>Destination URL<input type="url" name="url" required placeholder="https://example.com" /></label>}
                <label>Title<input type="text" name="title" required placeholder={createType === "text" ? "Study notes" : createType === "link" ? "My portfolio" : "Python Notes"} /></label>
                <label>Description<textarea name="description" rows="3" placeholder="Add a short description" /></label>
                <div className="form-grid">
                  <label>Collection<input type="text" name="collection" placeholder="Work, Study, Personal" /></label>
                  <label>Category<input type="text" name="category" placeholder="Education" /></label>
                </div>
                {createType !== "text" && <label>Tags<input type="text" name="tags" placeholder="notes, semester, important" /></label>}
                <div className="form-grid">
                  <label>Sharing<select name="sharingStatus" value={sharingStatus} onChange={(event) => setSharingStatus(event.target.value)}><option value="public">Public</option><option value="private">Private</option></select></label>
                  <label>Expires<input type="datetime-local" name="expiresAt" /></label>
                </div>
                <label>Password protection<input type="password" name="password" minLength="4" placeholder={sharingStatus === "private" ? "Required for private capsules" : "Optional"} required={sharingStatus === "private"} /></label>
                <div className="qr-options">
                  <label>QR color<input type="color" name="foreground" defaultValue="#17113b" /></label>
                  <label>Background<input type="color" name="background" defaultValue="#ffffff" /></label>
                  <label>Size<select name="qrSize" defaultValue="260"><option value="180">Small</option><option value="260">Medium</option><option value="360">Large</option><option value="520">Extra large</option></select></label>
                </div>
                <button type="button" className="ai-button" onClick={improveWithAI} disabled={aiLoading}>{aiLoading ? "Thinking..." : "✨ Improve with AI"}</button>
                {aiResult && <div className="ai-note"><strong>{aiResult.provider === "openai" ? "OpenAI suggestion" : "Local AI suggestion"}</strong><span>{aiResult.summary}</span><small>Safety: {aiResult.moderation?.risk || "low"} risk</small></div>}
                <button className="primary-button" type="submit" disabled={loading}>{loading ? (createType === "file" && uploadProgress > 0 ? `Uploading ${uploadProgress}%...` : "Creating...") : "Create capsule"} <span>→</span></button>
              </form>
            </div>

            <aside className="preview-card">
              <div className="preview-heading"><span>Live preview</span><span className="status-dot">Ready</span></div>
              <div className="phone-preview">
                <div className="qr-placeholder">{result ? <img src={`${result.qrLink}?t=${Date.now()}`} alt="Generated QR" /> : <span>QR</span>}</div>
                <h3>{result ? "Capsule ready" : "Your QR appears here"}</h3>
                <p>{result ? "Scan or share your capsule" : "Choose a capsule type to begin"}</p>
              </div>
              {result && <div className="preview-actions"><a href={result.fileLink} target="_blank" rel="noreferrer">Open</a><a href={result.qrLink} download="QR-CAPSULE.png">Download QR</a><button onClick={() => navigator.clipboard.writeText(result.fileLink)}>Copy link</button></div>}
            </aside>
          </section>
        )}

        {page === "ai" && (
          <section className="ai-studio">
            {!session ? (
              <div className="empty-state"><h2>Sign in to use AI Studio</h2><button className="primary-button" onClick={() => setAuthOpen(true)}>Sign in</button></div>
            ) : (
              <>
                <div className="ai-hero">
                  <div>
                    <span className="ai-kicker">INTELLIGENT WORKSPACE</span>
                    <h2>Turn every capsule into useful knowledge.</h2>
                    <p>Analyze your complete library, find conceptually related capsules, and get prioritized actions.</p>
                  </div>
                  <button className="primary-button" onClick={loadAiStudio} disabled={aiStudioLoading}>
                    {aiStudioLoading ? "Analyzing library..." : "✦ Run AI analysis"}
                  </button>
                </div>

                {aiStudioLoading && <div className="ai-loading"><span /><p>Reading titles, descriptions, tags and extracted document text...</p></div>}
                {aiStudio && !aiStudioLoading && (
                  <>
                    <div className="ai-overview">
                      <article><span>AI status</span><strong>{aiStudio.provider === "openai" ? "OpenAI" : "Local intelligence"}</strong></article>
                      <article><span>Capsules</span><strong>{aiStudio.metrics.total}</strong></article>
                      <article><span>Knowledge score</span><strong>{aiStudio.metrics.knowledgeScore}%</strong></article>
                      <article><span>Needs attention</span><strong>{aiStudio.metrics.needsAttention}</strong></article>
                    </div>
                    <div className="ai-insight-grid">
                      <article className="ai-summary-card">
                        <div className="ai-card-heading"><span>Workspace briefing</span><b>{aiStudio.provider === "openai" ? "AI" : "LOCAL"}</b></div>
                        <h3>{aiStudio.summary}</h3>
                        <div className="topic-list">{aiStudio.topTopics.map((topic) => <button key={topic.name} onClick={() => { setQuery(topic.name); setPage("uploads"); }}>{topic.name}<span>{topic.count}</span></button>)}</div>
                      </article>
                      <article className="ai-actions-card">
                        <h3>Recommended actions</h3>
                        {aiStudio.actions.map((action, index) => (
                          <button key={action.title} onClick={() => action.target === "collections" ? setPage("collections") : setPage("uploads")}>
                            <span>{index + 1}</span><div><strong>{action.title}</strong><small>{action.detail}</small></div><b>→</b>
                          </button>
                        ))}
                      </article>
                    </div>
                    <div className="ai-focus-grid">
                      {aiStudio.insights.map((insight) => (
                        <article className="ai-focus-card" key={insight.title}>
                          <span>{insight.label}</span><h3>{insight.title}</h3><p>{insight.detail}</p>
                        </article>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}
          </section>
        )}

        {page === "dashboard" && (
          <section className="dashboard-grid">
            {!session ? <div className="empty-state"><h2>Sign in to view analytics</h2><button className="primary-button" onClick={() => setAuthOpen(true)}>Sign in</button></div> : dashboard ? <>
              <article className="stat-card"><span>Total capsules</span><strong>{dashboard.totals.capsules}</strong></article>
              <article className="stat-card"><span>Total views</span><strong>{dashboard.totals.views}</strong></article>
              <article className="stat-card"><span>Downloads</span><strong>{dashboard.totals.downloads}</strong></article>
              <article className="stat-card"><span>Favorites</span><strong>{dashboard.totals.favorites}</strong></article>
              <article className="chart-card"><h3>Capsules by type</h3>{dashboard.byType.map((item) => <div className="bar-row" key={item.type}><span>{item.type}</span><div><i style={{ width: `${dashboard.totals.capsules ? item.count / dashboard.totals.capsules * 100 : 0}%` }} /></div><b>{item.count}</b></div>)}</article>
              <article className="chart-card"><h3>Collections</h3>{dashboard.collections.map((item) => <div className="collection-row" key={item.name}><span>{item.name}</span><b>{item.count}</b></div>)}</article>
              <article className="recent-card"><h3>Recent activity</h3>{dashboard.recent.map((file) => <div className="recent-row" key={file.id}><span>{file.title}</span><small>{file.viewCount} views · {file.downloadCount} downloads</small></div>)}</article>
            </> : <div className="empty-state">Loading analytics...</div>}
          </section>
        )}

        {(page === "uploads" || page === "collections") && (
          <section>
            <div className="toolbar">
              <input value={query} onChange={(event) => { setQuery(event.target.value); if (aiSearchResults) setAiSearchResults(null); }} placeholder="Search by meaning, topic or question..." />
              <select value={fileType} onChange={(event) => setFileType(event.target.value)}><option value="">All types</option><option value="pdf">PDF</option><option value="link">Link</option><option value="txt">Text</option><option value="png">Image</option></select>
              {page === "collections" && <select value={collection} onChange={(event) => setCollection(event.target.value)}><option value="">All collections</option>{collections.map((item) => <option key={item}>{item}</option>)}</select>}
              <select value={sort} onChange={(event) => setSort(event.target.value)}><option value="newest">Newest</option><option value="oldest">Oldest</option><option value="alphabetical">A–Z</option></select>
              <button className={favoritesOnly ? "filter-active" : ""} onClick={() => setFavoritesOnly((value) => !value)}>★ Favorites</button>
              <button className="ai-search-button" onClick={runAiSearch} disabled={aiSearchLoading}>{aiSearchLoading ? "Searching..." : "✦ AI search"}</button>
            </div>
            {aiSearchResults && <div className="ai-search-summary"><strong>AI found {aiSearchResults.results.length} relevant capsules</strong><span>{aiSearchResults.provider === "openai" ? "OpenAI ranking" : "Local semantic ranking"}</span><button onClick={() => setAiSearchResults(null)}>Clear</button></div>}
            {(aiSearchResults ? aiSearchResults.results.map((item) => item.capsule) : files).length === 0 ? <div className="empty-state"><h2>No capsules found</h2><p>Create one or adjust your filters.</p></div> : <div className="file-grid">{(aiSearchResults ? aiSearchResults.results.map((item) => item.capsule) : files).map((file) => (
              <article className="file-card" key={file.id}>
                <div className="file-card-top"><span className="file-badge">{file.capsuleType || file.fileType}</span><button className={file.favorite ? "favorite active" : "favorite"} onClick={() => toggleFavorite(file)}>★</button></div>
                <h3>{file.title}</h3><p>{file.description || "No description"}</p>
                {file.attachedFileCount > 1 && <div className="file-meta"><span>{file.attachedFileCount} files in capsule</span></div>}
                <div className="file-meta"><span>{file.collection || "Unsorted"}</span><span>{file.viewCount || 0} views</span></div>
                <div className="tag-list">{file.tags.map((tag) => <span key={tag}>{tag}</span>)}</div>
                <div className="card-actions"><a href={file.fileLink} target="_blank" rel="noreferrer">Open</a><button onClick={() => analyzeCapsule(file)}>AI</button><button onClick={() => regenerate(file.filename)}>QR</button><button onClick={() => setEditFile(file)}>Edit</button><button className="danger" onClick={() => deleteFile(file.filename)}>Delete</button></div>
                {file.qrLink && <img className="card-qr" src={`${file.qrLink}?t=${Date.now()}`} alt="QR code" />}
              </article>
            ))}</div>}
          </section>
        )}
      </main>

      {authOpen && <dialog open><form onSubmit={authenticate} className="modal-form">
        <h2>{authMode === "login" ? "Welcome back" : authMode === "register" ? "Create account" : "Reset password"}</h2>
        {authMode === "register" && <input name="name" placeholder="Name" required />}
        <input name="email" type="email" placeholder="Email" required />
        {authMode === "recover" && <input name="recoveryCode" placeholder="Recovery code" required />}
        <input name="password" type="password" placeholder={authMode === "recover" ? "New password" : "Password"} minLength="8" required />
        <button type="submit" className="primary-button">{authMode === "login" ? "Sign in" : authMode === "register" ? "Create account" : "Reset password"}</button>
        {authMode === "login" && <>
          <button type="button" onClick={() => setAuthMode("register")}>Create an account</button>
          <button type="button" onClick={() => setAuthMode("recover")}>Forgot password?</button>
        </>}
        {authMode !== "login" && <button type="button" onClick={() => setAuthMode("login")}>Back to sign in</button>}
        <button type="button" onClick={() => setAuthOpen(false)}>Close</button>
      </form></dialog>}

      {editFile && <dialog open><form onSubmit={saveEdit} className="modal-form"><h2>Edit capsule</h2><input name="title" defaultValue={editFile.title} required /><textarea name="description" defaultValue={editFile.description} /><input name="category" defaultValue={editFile.category} /><input name="collection" defaultValue={editFile.collection} /><input name="tags" defaultValue={(editFile.tags || []).join(", ")} /><select name="sharingStatus" defaultValue={editFile.sharingStatus}><option value="public">Public</option><option value="private">Private</option></select><input name="expiresAt" type="datetime-local" defaultValue={editFile.expiresAt ? new Date(editFile.expiresAt).toISOString().slice(0,16) : ""} /><input name="password" type="password" placeholder="New password (leave empty to remove)" /><div className="qr-options"><label>QR color<input type="color" name="foreground" defaultValue={editFile.qrSettings?.foreground || "#17113b"} /></label><label>Background<input type="color" name="background" defaultValue={editFile.qrSettings?.background || "#ffffff"} /></label><select name="qrSize" defaultValue={editFile.qrSettings?.size || 260}><option value="180">Small</option><option value="260">Medium</option><option value="360">Large</option><option value="520">Extra large</option></select></div><button type="submit" className="primary-button">Save changes</button><button type="button" onClick={() => setEditFile(null)}>Cancel</button></form></dialog>}
      {aiFile && <dialog open><form onSubmit={chatWithCapsule} className="modal-form ai-modal"><h2>AI · {aiFile.title}</h2><div className="ai-actions"><button type="button" onClick={() => analyzeCapsule(aiFile, "analyze")}>Summarize & tag</button><button type="button" onClick={() => analyzeCapsule(aiFile, "ocr")}>Extract text</button><button type="button" onClick={() => analyzeCapsule(aiFile, "recommend")}>Recommendations</button><button type="button" onClick={() => analyzeCapsule(aiFile, "keypoints")}>Key points</button><button type="button" onClick={() => analyzeCapsule(aiFile, "highlight")}>Highlight important</button><button type="button" onClick={() => analyzeCapsule(aiFile, "simplify")}>Explain simply</button><button type="button" onClick={() => analyzeCapsule(aiFile, "summarize")}>Generate summary</button><button type="button" onClick={() => analyzeCapsule(aiFile, "translate")}>Translate capsule</button></div><label>PDF pages (optional)<input value={aiPageRange} onChange={(event) => setAiPageRange(event.target.value)} placeholder="Example: 3 or 3-8" /></label><label>Translation language<select value={aiLanguage} onChange={(event) => setAiLanguage(event.target.value)}><option>Hindi</option><option>English</option><option>Spanish</option><option>French</option><option>German</option></select></label>{aiChatAnswer && <pre className="ai-answer">{aiChatAnswer}</pre>}<input value={aiChatMessage} onChange={(event) => setAiChatMessage(event.target.value)} placeholder="Ask about this capsule..." /><button type="submit" className="primary-button">Ask AI</button><button type="button" onClick={() => setAiFile(null)}>Close</button></form></dialog>}
    </div>
  );
}
