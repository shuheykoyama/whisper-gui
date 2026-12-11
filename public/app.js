// The selection row under the drop zone: shows the chosen file names. Without this file the row is
// always visible and the form still works (the input lies over the zone, "取り消し" is a reset button).
const form = document.querySelector(".upload");
const input = form.querySelector("input[type=file]");
const picked = form.querySelector(".picked");
const info = picked.querySelector(".picked-info");
const names = picked.querySelector(".picked-names");
const start = picked.querySelector(".btn-primary");

function sync() {
  const files = [...input.files];
  picked.hidden = files.length === 0;
  info.hidden = files.length === 0;
  start.disabled = files.length === 0;
  names.textContent = files.map((file) => file.name).join("、");
}

input.addEventListener("change", sync);
// a reset (the button, or the page after an accepted upload) empties the input only after the event
form.addEventListener("reset", () => setTimeout(sync));
sync();
