const form = document.getElementById("upload");
const input = document.getElementById("files");
const list = document.getElementById("upload-list");
const MAX = 20 * 1024 * 1024;

async function send(file, row) {
  if (file.size > MAX) return finish(row, `${file.name}: over 20 MB, not uploaded.`, false);
  row.textContent = `${file.name}: uploading`;
  const body = new FormData();
  body.append("file", file);
  try {
    const response = await fetch(form.action, { method: "POST", body, headers: { Accept: "application/json" } });
    const result = await response.json().catch(() => ({}));
    finish(row, result.ok ? `${file.name}: uploaded` : `${file.name}: ${result.error ?? "RiserQuote didn't answer properly. Wait a minute and try this file again."}`, result.ok);
  } catch {
    finish(row, `${file.name}: the connection dropped. Try this file again.`, false);
  }
}

function finish(row, text, ok) {
  row.textContent = text;
  row.className = ok ? "ok" : "bad";
}

async function upload(files) {
  const queue = [...files].map((file) => {
    const row = document.createElement("li");
    row.textContent = `${file.name}: waiting`;
    list.append(row);
    return [file, row];
  });
  form.querySelector("button").disabled = true;
  const next = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) await send(...job);
  };
  await Promise.all([next(), next()]);
  form.querySelector("button").disabled = false;
  input.value = "";
  if (!list.querySelector(".bad")) return location.reload();
  const row = document.createElement("li"), link = document.createElement("a");
  link.href = "/app/reports";
  link.textContent = "Show the reports that were uploaded";
  row.append(link);
  list.append(row);
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  list.replaceChildren();
  void upload(input.files);
});
form.addEventListener("dragover", (event) => { event.preventDefault(); form.classList.add("over"); });
form.addEventListener("dragleave", () => form.classList.remove("over"));
form.addEventListener("drop", (event) => {
  event.preventDefault();
  form.classList.remove("over");
  list.replaceChildren();
  void upload(event.dataTransfer.files);
});
