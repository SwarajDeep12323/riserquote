for (const form of document.querySelectorAll("form[data-confirm]")) {
  // Two clicks instead of a browser dialog.
  form.addEventListener("submit", (event) => {
    if (form.dataset.armed) return;
    event.preventDefault();
    form.dataset.armed = "1";
    const button = form.querySelector("button");
    button.dataset.label = button.textContent;
    button.textContent = `${form.dataset.confirm} Click again to confirm.`;
    setTimeout(() => { delete form.dataset.armed; button.textContent = button.dataset.label; }, 6000);
  });
}

// Approving locks the saved version, so unsaved edits must be saved first.
const edit = document.querySelector('form[action*="/edit?"]');
if (edit) {
  const hold = () => {
    for (const button of document.querySelectorAll('form[action*="/approve?"] button, form[action*="/submit?"] button')) {
      if (button.disabled) continue;
      button.disabled = true;
      const note = document.createElement("p");
      note.className = "flag";
      note.textContent = "You have unsaved changes above. Save them first.";
      button.after(note);
    }
  };
  if (edit.dataset.unsaved) hold();
  edit.addEventListener("input", hold);
}

for (const button of document.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", async () => {
    const source = document.querySelector(button.dataset.copy);
    try {
      await navigator.clipboard.writeText(source.value);
      button.textContent = "Copied";
    } catch {
      source.select();
      button.textContent = "Press Ctrl+C to copy";
    }
  });
}
