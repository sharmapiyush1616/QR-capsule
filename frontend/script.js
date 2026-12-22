
const fileInput = document.getElementById("fileInput");
const uploadButton = document.getElementById("uploadButton");

const homeButton = document.getElementById("homeButton");
const uploadsButton = document.getElementById("uploadsButton");

const homeSection = document.getElementById("homeSection");
const uploadsSection = document.getElementById("uploadsSection");

const API_URL = "http://192.168.2.118:8000";


// ===============================
// UPLOAD FILE
// ===============================

uploadButton.addEventListener("click", async function() {

    const file = fileInput.files[0];

    const title = document.getElementById("fileTitle").value.trim();
    const description = document.getElementById("fileDescription").value.trim();

    if (!file) {
        alert("Please select a file first!");
        return;
    }

    if (!title) {
        alert("Please enter a file title!");
        return;
    }

    const formData = new FormData();

    formData.append("file", file);
    formData.append("title", title);
    formData.append("description", description);

    try {

        uploadButton.disabled = true;
        uploadButton.textContent = "Uploading...";

        const response = await fetch(API_URL + "/upload-file", {
            method: "POST",
            body: formData
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.detail || "Upload failed");
        }

        const resultDiv = document.getElementById("result");

        resultDiv.innerHTML = `
            <h2>File Uploaded Successfully!</h2>

<img src="${data.qr_link}?t=${Date.now()}"
     width="200">

            <br><br>

            <a href="${data.file_link}" target="_blank">
                Open Uploaded File
            </a>

            <br><br>

            <a href="${data.qr_link}"
               download="QR_CAPSULE.png">
                <button class="download-btn">
                    Download QR
                </button>
            </a>

            <br><br>

            <button class="download-btn" id="shareQR">
                Share QR
            </button>
        `;

        document.getElementById("shareQR").addEventListener(
            "click",
            async function() {

                try {

                    const qrResponse = await fetch(data.qr_link);
                    const blob = await qrResponse.blob();

                    const qrFile = new File(
                        [blob],
                        "QR_CAPSULE.png",
                        { type: "image/png" }
                    );

                    if (
                        navigator.share &&
                        navigator.canShare &&
                        navigator.canShare({ files: [qrFile] })
                    ) {

                        await navigator.share({
                            files: [qrFile],
                            title: "QR CAPSULE",
                            text: "Scan this QR to view my file!"
                        });

                    } else {

                        await navigator.clipboard.writeText(data.file_link);
                        alert("File link copied!");

                    }

                } catch (error) {

                    alert("Unable to share QR: " + error.message);

                }

            }
        );

        fileInput.value = "";
        document.getElementById("fileTitle").value = "";
        document.getElementById("fileDescription").value = "";

    } catch (error) {

        alert("Error: " + error.message);

    } finally {

        uploadButton.disabled = false;
        uploadButton.textContent = "Upload & Generate QR";

    }

});


// ===============================
// NAVIGATION
// ===============================

homeButton.addEventListener("click", function() {

    homeSection.style.display = "block";
    uploadsSection.style.display = "none";

});

uploadsButton.addEventListener("click", function() {

    homeSection.style.display = "none";
    uploadsSection.style.display = "block";

    loadFiles();

});


// ===============================
// LOAD MY UPLOADS
// ===============================

async function loadFiles() {

    const fileList = document.getElementById("fileList");
    const totalFiles = document.getElementById("totalFiles");

    try {

        fileList.innerHTML = "Loading files...";

        const response = await fetch(API_URL + "/my-files");
        const data = await response.json();

        if (!response.ok) {
            throw new Error("Unable to load files");
        }

        totalFiles.textContent = data.files.length;

        if (data.files.length === 0) {

            fileList.innerHTML = "No files uploaded yet.";
            return;

        }

        fileList.innerHTML = "";

        // Display uploaded files

        data.files.forEach(function(file, index) {

            fileList.innerHTML += `
                <div class="file-item">

                    <h3>${file.filename}</h3>

                    <a href="${file.file_link}" target="_blank">
                        View File
                    </a>

                    <br><br>

                    <button class="download-btn generateQR"
                        data-filename="${file.filename}"
                        data-index="${index}">
                        Generate QR
                    </button>

                    <br><br>

                    <button class="download-btn deleteFile"
                        data-filename="${file.filename}">
                        Delete File
                    </button>

                    <div id="qrResult${index}"></div>

                </div>
            `;

        });


        // ===============================
        // GENERATE QR FOR OLD FILES
        // ===============================

        document.querySelectorAll(".generateQR").forEach(
            function(button) {

                button.addEventListener("click", async function() {

                    const filename = button.dataset.filename;
                    const index = button.dataset.index;

                    try {

                        const response = await fetch(
                            API_URL + "/generate-file-qr/" +
                            encodeURIComponent(filename),
                            {
                                method: "POST"
                            }
                        );

                        const result = await response.json();

                        if (!response.ok) {
                            throw new Error(
                                result.detail || "QR generation failed"
                            );
                        }

                        const qrResult = document.getElementById(
                            "qrResult" + index
                        );

                        qrResult.innerHTML = `
                            <br>

                            <img src="${result.qr_link}?t=${Date.now()}"
                                 width="180">

                            <br><br>

                            <a href="${result.qr_link}"
                               download="QR_${filename}.png">
                                Download QR
                            </a>

                            <br><br>

                            <button class="download-btn shareQR">
                                Share QR
                            </button>
                        `;


                        // SHARE OLD FILE QR

                        const shareButton =
                            qrResult.querySelector(".shareQR");

                        shareButton.addEventListener(
                            "click",
                            async function() {

                                try {

                                    const qrResponse = await fetch(
                                        result.qr_link
                                    );

                                    const blob = await qrResponse.blob();

                                    const qrFile = new File(
                                        [blob],
                                        "QR_" + filename + ".png",
                                        { type: "image/png" }
                                    );

                                    if (
                                        navigator.share &&
                                        navigator.canShare &&
                                        navigator.canShare({
                                            files: [qrFile]
                                        })
                                    ) {

                                        await navigator.share({
                                            files: [qrFile],
                                            title: "QR CAPSULE",
                                            text: "Scan this QR to view my file!"
                                        });

                                    } else {

                                        await navigator.clipboard.writeText(
                                            result.qr_link
                                        );

                                        alert("QR link copied!");

                                    }

                                } catch (error) {

                                    alert(
                                        "Unable to share: " + error.message
                                    );

                                }

                            }
                        );

                    } catch (error) {

                        alert("Error: " + error.message);

                    }

                });

            }
        );


        // ===============================
        // DELETE FILE
        // ===============================

        document.querySelectorAll(".deleteFile").forEach(
            function(button) {

                button.addEventListener("click", async function() {

                    const filename = button.dataset.filename;

                    const confirmDelete = confirm(
                        "Are you sure you want to delete " + filename + "?"
                    );

                    if (!confirmDelete) {
                        return;
                    }

                    try {

                        const response = await fetch(
                            API_URL + "/delete-file/" +
                            encodeURIComponent(filename),
                            {
                                method: "DELETE"
                            }
                        );

                        const result = await response.json();

                        if (!response.ok) {

                            throw new Error(
                                result.detail || "Deletion failed"
                            );

                        }

                        alert("File deleted successfully!");

                        loadFiles();

                    } catch (error) {

                        alert("Error: " + error.message);

                    }

                });

            }
        );

    } catch (error) {

        fileList.innerHTML = "Error loading files: " + error.message;

    }

}
