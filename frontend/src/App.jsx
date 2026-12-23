import { useEffect, useState } from "react";

const API_URL = (import.meta.env.VITE_API_URL || `${window.location.protocol}//${window.location.hostname}:8000`).replace(/\/$/, "");

export default function App() {
  const [page, setPage] = useState("home");
  const [files, setFiles] = useState([]);
  const [result, setResult] = useState(null);
  const [query, setQuery] = useState("");
  const [fileType, setFileType] = useState("");
  const [category, setCategory] = useState("");
  const [sort, setSort] = useState("newest");
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState("login");
  const [editFile, setEditFile] = useState(null);
  const [session, setSession] = useState(localStorage.getItem("QR_CAPSULE_SESSION"));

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

  async function loadFiles() {
    const params = new URLSearchParams({ q: query, file_type: fileType, category, sort });
    try {
      const data = await api(`/capsules/search?${params}`);
      setFiles(data.files);
    } catch (error) {
      alert(error.message);
    }
  }

  useEffect(() => {
    if (page === "uploads") loadFiles();
  }, [page, query, fileType, category, sort]);

  async function upload(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const button = event.nativeEvent.submitter;
    button.disabled = true;
    button.textContent = "Uploading...";
    try {
      const data = await api("/upload-file", { method: "POST", body: form });
      setResult(data);
      event.currentTarget.reset();
    } catch (error) {
      alert(error.message);
    } finally {
      button.disabled = false;
      button.textContent = "Generate QR Code";
    }
  }

  async function deleteFile(filename) {
    if (!confirm("Permanently delete this file and QR code?")) return;
    try {
      await api(`/delete-file/${encodeURIComponent(filename)}`, { method: "DELETE" });
      loadFiles();
    } catch (error) {
      alert(error.message);
    }
  }

  async function regenerate(filename) {
    try {
      await api(`/generate-file-qr/${encodeURIComponent(filename)}`, { method: "POST" });
      loadFiles();
    } catch (error) {
      alert(error.message);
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
      localStorage.setItem("QR_CAPSULE_SESSION", data.sessionToken);
      setSession(data.sessionToken);
      setAuthOpen(false);
    } catch (error) {
      alert(error.message);
    }
  }

  function logout() {
    localStorage.removeItem("QR_CAPSULE_SESSION");
    setSession(null);
  }

  async function saveEdit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payload = Object.fromEntries(form);
    payload.tags = String(payload.tags || "").split(",").map((tag) => tag.trim()).filter(Boolean);
    try {
      await api(`/capsules/${encodeURIComponent(editFile.filename)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      setEditFile(null);
      loadFiles();
    } catch (error) {
      alert(error.message);
    }
  }

  return (
    <>
      <nav>
        <h2>QR CAPSULE</h2>
        <div className="nav-links">
          <button onClick={() => setPage("home")}>Home</button>
          <button onClick={() => setPage("uploads")}>My Uploads</button>
          {session ? <button onClick={logout}>Logout</button> : <button onClick={() => setAuthOpen(true)}>Login</button>}
        </div>
      </nav>

      {page === "home" && (
        <main>
          <section className="hero">
            <h1>One QR.<br /><span>Infinite Possibilities.</span></h1>
            <p>Upload your content, generate a QR code and share everything with a single scan.</p>
          </section>
          <form className="generator" onSubmit={upload}>
            <h2>Create Your QR Code</h2>
            <label>Select your file<input type="file" name="file" required /></label>
            <label>Custom title<input type="text" name="title" placeholder="Python Notes" required /></label>
            <label>Description<textarea name="description" placeholder="Important study material" rows="3" /></label>
            <label>Category<input type="text" name="category" placeholder="Education, Work, Personal" /></label>
            <label>Tags<input type="text" name="tags" placeholder="notes, semester, python" /></label>
            <label>Sharing<select name="sharingStatus"><option value="public">Public</option><option value="private">Private</option></select></label>
            <button type="submit">Generate QR Code</button>
          </form>
          {result && (
            <div className="result">
              <h2>File Uploaded Successfully!</h2>
              <img src={`${result.qrLink}?t=${Date.now()}`} width="220" alt="QR code" />
              <div className="result-actions">
                <a href={result.fileLink} target="_blank" rel="noreferrer">Open Uploaded File</a>
                <a href={result.qrLink} download="QR_CAPSULE.png">Download QR</a>
                <button type="button" onClick={() => navigator.clipboard.writeText(result.fileLink)}>Copy Link</button>
              </div>
            </div>
          )}
        </main>
      )}

      {page === "uploads" && (
        <main>
          <h1>My Uploads</h1>
          <p>Manage all your uploaded content.</p>
          <div className="search-row">
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search title, description, filename or tags..." />
            <select value={fileType} onChange={(event) => setFileType(event.target.value)}>
              <option value="">All types</option><option value="pdf">PDF</option><option value="png">PNG</option><option value="jpg">JPG</option><option value="mp4">MP4</option>
            </select>
            <select value={category} onChange={(event) => setCategory(event.target.value)}>
              <option value="">All categories</option>
              {[...new Set(files.map((file) => file.category).filter(Boolean))].sort().map((item) => <option key={item}>{item}</option>)}
            </select>
            <select value={sort} onChange={(event) => setSort(event.target.value)}>
              <option value="newest">Newest</option><option value="oldest">Oldest</option><option value="alphabetical">Alphabetical</option>
            </select>
          </div>
          <div className="file-grid">
            {files.map((file) => (
              <article className="file-item" key={file.id}>
                <div className="file-badge">{file.fileType.toUpperCase()}</div>
                <h3>{file.title}</h3>
                <p>{file.description || "No description"}</p>
                <small>{file.originalFilename}</small>
                <div className="tag-list">{file.tags.map((tag) => <span key={tag}>{tag}</span>)}</div>
                <p className="meta">{file.category} · {new Date(file.createdAt).toLocaleDateString()}</p>
                <div className="card-actions">
                  <a href={file.fileLink} target="_blank" rel="noreferrer">View</a>
                  <button onClick={() => regenerate(file.filename)}>Generate QR</button>
                  <button onClick={() => setEditFile(file)}>Edit</button>
                  <button className="danger" onClick={() => deleteFile(file.filename)}>Delete</button>
                </div>
                {file.qrLink && <img className="card-qr" src={`${file.qrLink}?t=${Date.now()}`} alt="QR code" />}
              </article>
            ))}
          </div>
        </main>
      )}

      {authOpen && (
        <dialog open>
          <form onSubmit={authenticate} className="modal-form">
            <h2>{authMode === "login" ? "Login" : "Create Account"}</h2>
            {authMode === "register" && <input name="name" placeholder="Name" required />}
            <input name="email" type="email" placeholder="Email" required />
            <input name="password" type="password" placeholder="Password" minLength="8" required />
            <button type="submit">{authMode === "login" ? "Login" : "Register"}</button>
            <button type="button" onClick={() => setAuthMode(authMode === "login" ? "register" : "login")}>
              {authMode === "login" ? "Create an account" : "Already have an account"}
            </button>
            <button type="button" onClick={() => setAuthOpen(false)}>Close</button>
          </form>
        </dialog>
      )}

      {editFile && (
        <dialog open>
          <form onSubmit={saveEdit} className="modal-form">
            <h2>Edit Capsule</h2>
            <input name="title" defaultValue={editFile.title} required />
            <textarea name="description" defaultValue={editFile.description} />
            <input name="category" defaultValue={editFile.category} />
            <input name="tags" defaultValue={editFile.tags.join(", ")} />
            <select name="sharingStatus" defaultValue={editFile.sharingStatus}>
              <option value="public">Public</option><option value="private">Private</option>
            </select>
            <button type="submit">Save Changes</button>
            <button type="button" onClick={() => setEditFile(null)}>Cancel</button>
          </form>
        </dialog>
      )}
    </>
  );
}
