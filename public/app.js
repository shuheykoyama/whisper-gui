// The drop zone and the selection row under it. Without this file the button still opens the dialog,
// the row is always visible and the form works ("取り消し" is a reset button); only dropping needs this file.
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
// the input lies under the button only, so the zone takes the files that are dropped on it
const zone = form.querySelector(".zone");
zone.addEventListener("dragover", (event) => event.preventDefault());
zone.addEventListener("drop", (event) => {
  event.preventDefault();
  input.files = event.dataTransfer.files;
  sync();
});
// a reset (the button, or the page after an accepted upload) empties the input only after the event
form.addEventListener("reset", () => setTimeout(sync));
sync();
