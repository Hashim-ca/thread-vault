/// <reference lib="dom" />
import {
  archiveByteLimit,
  openArchive,
  type ThreadArchive,
} from "../../packages/client-runtime/src/threadArchive.ts";

const form = document.querySelector("form")!;
const file = document.querySelector<HTMLInputElement>("[type=file]")!;
const password = document.querySelector<HTMLInputElement>("[type=password]")!;
const unlock = form.querySelector("button")!;
const error = document.querySelector<HTMLElement>("[role=alert]")!;
const main = document.querySelector("main")!;
const title = document.querySelector("h2")!;
const search = main.querySelector("input")!;
const count = main.querySelector("output")!;
const results = main.querySelector("section")!;
const more = document.querySelector<HTMLButtonElement>("#more")!;
const lock = document.querySelector<HTMLButtonElement>("#lock")!;
let generation = 0;
let entries: ThreadArchive["entries"] = [];
let limit = 50;

function clearReader() {
  generation++;
  entries = [];
  results.replaceChildren();
  title.textContent = count.textContent = error.textContent = search.value = "";
  main.hidden = lock.hidden = true;
  form.hidden = unlock.disabled = false;
  form.reset();
}

function render() {
  const query = search.value.toLowerCase();
  const matches = query
    ? entries.filter(
        ({ kind, text, preview }) =>
          kind.toLowerCase().includes(query) ||
          text.toLowerCase().includes(query) ||
          preview?.toLowerCase().includes(query),
      )
    : entries;
  count.textContent = `${matches.length} of ${entries.length} items`;
  results.replaceChildren();
  for (const { kind, text, preview } of matches.slice(0, limit)) {
    const card = document.createElement("article");
    const label = document.createElement("strong");
    label.textContent = kind.replaceAll("_", " ");
    const body = document.createElement("pre");
    body.textContent = text;
    card.append(label);
    if (preview !== undefined) {
      const command = document.createElement("pre");
      command.textContent = preview;
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "Stored details";
      details.append(summary, body);
      card.append(command, details);
    } else {
      card.append(body);
    }
    results.append(card);
  }
  more.hidden = limit >= matches.length;
}

form.onsubmit = async (event) => {
  event.preventDefault();
  const source = file.files?.[0];
  if (!source || unlock.disabled) return;
  const attempt = ++generation;
  const secret = password.value;
  password.value = error.textContent = "";
  unlock.disabled = true;
  lock.hidden = false;
  try {
    if (source.size > archiveByteLimit) throw new Error("Oversized archive.");
    const archive = await openArchive(new Uint8Array(await source.arrayBuffer()), secret);
    if (attempt !== generation || document.hidden) return;
    form.reset();
    form.hidden = true;
    title.textContent = archive.title;
    entries = archive.entries;
    limit = 50;
    render();
    main.hidden = false;
    search.focus();
  } catch {
    if (attempt !== generation) return;
    clearReader();
    error.textContent = "Cannot unlock. Check the file and passphrase.";
  }
};

lock.onclick = clearReader;
window.onpagehide = clearReader;
document.onvisibilitychange = () => {
  if (document.hidden) clearReader();
};
document.onkeydown = (event) => {
  if (event.key === "Escape") clearReader();
};
search.oninput = () => {
  limit = 50;
  render();
};
more.onclick = () => {
  limit += 50;
  render();
};
