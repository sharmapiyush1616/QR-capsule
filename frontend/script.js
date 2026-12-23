const API_URL = (
    window.QR_CAPSULE_API_URL ||
    localStorage.getItem("QR_CAPSULE_API_URL") ||
    `${window.location.protocol}//${window.location.hostname}:8000`
).replace(/\/$/, "");

const sessionToken = () => localStorage.getItem("QR_CAPSULE_SESSION");
const apiHeaders = () => sessionToken() ? { "X-Session-Token": sessionToken() } : {};

const homeSection = document.getElementById("homeSection");
const uploadsSection = document.getElementById("uploadsSection");
const fileList = document.getElementById("fileList");
const totalFiles = document.getElementById("totalFiles");
const authDialog = document.getElementById("authDialog");
const editDialog = document.getElementById("editDialog");
let authMode = "login";
let editingFilename = null;
let searchTimer = null;

document.getElementById("homeButton").addEventListener("click", () => {
    homeSection.style.display = "block";
    uploadsSection.style.display = "none";
});

document.getElementById("uploadsButton").addEventListener("click", () => {
    homeSection.style.display = "none";
    uploadsSection.style.display = "block";
    loadFiles();
});

async function apiFetch(path, options = {}) {
    const response = await fetch(API_URL + path, {
        ...options,
        headers: { ...apiHeaders(), ...(options.headers || {}) },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || data.message || "Request failed");
    return data;
}

document.getElementById("uploadButton").addEventListener("click", async () => {
    const file = document.getElementById("fileInput").files[0];
    const title = document.getElementById("fileTitle").value.trim();
    const description = document.getElementById("fileDescription").value.trim();
    if (!file) return alert("Please select a file.");
    if (!title) return alert("Please enter a title.");

    const form = new FormData();
    form.append("file", file);
    form.append("title", title);
    form.append("description", description);
    form.append("category", document.getElementById("fileCategory").value.trim() || "General");
    form.append("tags", document.getElementById("fileTags").value.trim());
    form.append("sharing_status", document.getElementById("sharingStatus").value);

    const button = document.getElementById("uploadButton");
    button.disabled = true;
    button.textContent = "Uploading...";
    try {
        const data = await apiFetch("/upload-file", { method: "POST", body: form });
        document.getElementById("result").innerHTML = `
            <h2>File Uploaded Successfully!</h2>
            <img src="${escapeHtml(data.qr_link)}?t=${Date.now()}" width="200" alt="QR code">
            <div class="result-actions">
                <a href="${escapeHtml(data.file_link)}" target="_blank">Open Uploaded File</a>
                <a href="${escapeHtml(data.qr_link)}" download="QR_CAPSULE.png">Download QR</a>
                <button type="button" id="copyFileLink">Copy Share Link</button>
            </div>`;
        document.getElementById("copyFileLink").addEventListener("click", async () => {
            await navigator.clipboard.writeText(data.file_link);
            alert("Share link copied.");
        });
        ["fileInput", "fileTitle", "fileDescription", "fileCategory", "fileTags"].forEach((id) => {
            document.getElementById(id).value = "";
        });
        loadFiles();
    } catch (error) {
        alert(error.message);
    } finally {
        button.disabled = false;
        button.textContent = "Generate QR Code";
    }
});

async function loadFiles() {
    const q = document.getElementById("searchFiles").value.trim();
    const fileType = document.getElementById("fileTypeFilter").value;
    const category = document.getElementById("categoryFilter").value;
    const sort = document.getElementById("sortFilter").value;
    const params = new URLSearchParams({ q, file_type: fileType, category, sort });
    fileList.textContent = "Loading files...";
    try {
        const data = await apiFetch("/capsules/search?" + params.toString());
        totalFiles.textContent = data.files.length;
        if (!data.files.length) {
            fileList.innerHTML = '<p class="empty-state">No matching capsules found.</p>';
            return;
        }
        fileList.innerHTML = data.files.map((file) => `
            <article class="file-item">
                <div class="file-badge">${escapeHtml(file.file_type.toUpperCase())}</div>
                <h3>${escapeHtml(file.title)}</h3>
                <p>${escapeHtml(file.description || "No description")}</p>
                <small>${escapeHtml(file.original_filename)}</small>
                <div class="tag-list">${file.tags.map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}</div>
                <p class="meta">${escapeHtml(file.category)} · ${new Date(file.created_at).toLocaleDateString()}</p>
                <div class="card-actions">
                    <a href="${escapeHtml(file.file_link)}" target="_blank">View</a>
                    <button type="button" data-action="qr" data-filename="${encodeURIComponent(file.filename)}">Generate QR</button>
                    <button type="button" data-action="edit" data-filename="${encodeURIComponent(file.filename)}">Edit</button>
                    <button type="button" class="danger" data-action="delete" data-filename="${encodeURIComponent(file.filename)}">Delete</button>
                </div>
                ${file.qr_link ? `<div class="card-qr"><img src="${escapeHtml(file.qr_link)}?t=${Date.now()}" alt="QR"></div>` : ""}
            </article>
        `).join("");
        bindFileActions();
        updateCategoryFilter(data.files);
    } catch (error) {
        fileList.innerHTML = `<p class="error-state">${escapeHtml(error.message)}</p>`;
    }
}

function bindFileActions() {
    document.querySelectorAll("[data-action]").forEach((button) => {
        button.addEventListener("click", async () => {
            const filename = decodeURIComponent(button.dataset.filename);
            if (button.dataset.action === "delete") return deleteCapsule(filename);
            if (button.dataset.action === "edit") return openEdit(filename, button);
            try {
                const data = await apiFetch("/generate-file-qr/" + encodeURIComponent(filename), { method: "POST" });
                loadFiles();
                alert("QR generated.");
            } catch (error) {
                alert(error.message);
            }
        });
    });
}

async function deleteCapsule(filename) {
    if (!confirm("Permanently delete this file and QR code?")) return;
    try {
        await apiFetch("/delete-file/" + encodeURIComponent(filename), { method: "DELETE" });
        loadFiles();
    } catch (error) {
        alert(error.message);
    }
}

async function openEdit(filename, button) {
    editingFilename = filename;
    const card = button.closest(".file-item");
    document.getElementById("editTitle").value = card.querySelector("h3").textContent;
    document.getElementById("editDescription").value = card.querySelector("p").textContent === "No description" ? "" : card.querySelector("p").textContent;
    document.getElementById("editCategory").value = card.querySelector(".meta").textContent.split(" · ")[0];
    document.getElementById("editTags").value = Array.from(card.querySelectorAll(".tag-list span")).map((tag) => tag.textContent).join(", ");
    editDialog.showModal();
}

document.getElementById("editForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = {
        title: document.getElementById("editTitle").value.trim(),
        description: document.getElementById("editDescription").value.trim(),
        category: document.getElementById("editCategory").value.trim() || "General",
        tags: document.getElementById("editTags").value.split(",").map((tag) => tag.trim()).filter(Boolean),
        sharing_status: document.getElementById("editSharing").value,
    };
    try {
        await apiFetch("/capsules/" + encodeURIComponent(editingFilename), {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        });
        editDialog.close();
        loadFiles();
    } catch (error) {
        alert(error.message);
    }
});

document.getElementById("editClose").addEventListener("click", () => editDialog.close());

["searchFiles", "fileTypeFilter", "categoryFilter", "sortFilter"].forEach((id) => {
    document.getElementById(id).addEventListener(id === "searchFiles" ? "input" : "change", () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(loadFiles, id === "searchFiles" ? 250 : 0);
    });
});

function updateCategoryFilter(files) {
    const select = document.getElementById("categoryFilter");
    const current = select.value;
    const categories = [...new Set(files.map((file) => file.category).filter(Boolean))].sort();
    select.innerHTML = '<option value="">All categories</option>' +
        categories.map((category) => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join("");
    select.value = current;
}

function escapeHtml(value) {
    return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}

document.getElementById("authButton").addEventListener("click", () => {
    if (sessionToken()) {
        localStorage.removeItem("QR_CAPSULE_SESSION");
        document.getElementById("authButton").textContent = "Login";
        alert("Logged out.");
        loadFiles();
    } else {
        authDialog.showModal();
    }
});

document.getElementById("authMode").addEventListener("click", () => {
    authMode = authMode === "login" ? "register" : "login";
    document.getElementById("authTitle").textContent = authMode === "login" ? "Login" : "Create Account";
    document.getElementById("authSubmit").textContent = authMode === "login" ? "Login" : "Register";
    document.getElementById("authName").style.display = authMode === "login" ? "none" : "block";
    document.getElementById("authMode").textContent = authMode === "login" ? "Create an account" : "Already have an account";
});

document.getElementById("authClose").addEventListener("click", () => authDialog.close());

document.getElementById("authForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = document.getElementById("authEmail").value.trim();
    const password = document.getElementById("authPassword").value;
    try {
        let data;
        if (authMode === "register") {
            data = await apiFetch("/auth/register", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    name: document.getElementById("authName").value.trim(),
                    email,
                    password,
                }),
            });
        } else {
            data = await apiFetch("/auth/login", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email, password }),
            });
        }
        localStorage.setItem("QR_CAPSULE_SESSION", data.session_token);
        document.getElementById("authButton").textContent = "Logout";
        authDialog.close();
        loadFiles();
    } catch (error) {
        alert(error.message);
    }
});
