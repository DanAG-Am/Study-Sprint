const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function createApp() {
  const elements = new Map();
  const document = {
    querySelector(selector) {
      if (!elements.has(selector)) {
        elements.set(selector, {
          value: "",
          textContent: "",
          innerHTML: "",
          hidden: false,
          options: [],
          listeners: {},
          addEventListener(event, callback) { this.listeners[event] = callback; }
        });
      }
      return elements.get(selector);
    },
    addEventListener() {}
  };
  document.querySelector("#activity").value = "quiz";
  const context = vm.createContext({
    document,
    window: {},
    localStorage: { getItem: () => null },
    TextDecoder,
    fetch: async () => ({ ok: true, json: async () => ({ mode: "local" }) })
  });
  const source = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");
  vm.runInContext(source, context);
  return { context, elements };
}

function textFile(name, text) {
  const bytes = Buffer.from(text);
  return { name, size: bytes.length, arrayBuffer: async () => bytes };
}

test("text imports replace notes and reject invalid or oversized files without losing them", async () => {
  const { context, elements } = createApp();
  context.file = textFile("notes.md", "  Imported notes  ");
  await vm.runInContext("importNotes(file)", context);
  assert.equal(elements.get("#notes").value, "Imported notes");
  assert.match(elements.get("#upload-status").textContent, /Imported notes.md/);

  context.file = textFile("long.txt", "x".repeat(20_001));
  await vm.runInContext("importNotes(file)", context);
  assert.match(elements.get("#form-error").textContent, /20,000 characters/);
  assert.equal(elements.get("#notes").value, "Imported notes");

  context.file = textFile("wrong.jpg", "not notes");
  await vm.runInContext("importNotes(file)", context);
  assert.match(elements.get("#form-error").textContent, /Choose a TXT/);
  assert.equal(elements.get("#notes").value, "Imported notes");
});

test("editing notes while a file is being read prevents stale replacement", async () => {
  const { context, elements } = createApp();
  let finishRead;
  context.file = {
    name: "notes.txt",
    size: 10,
    arrayBuffer: () => new Promise((resolve) => { finishRead = resolve; })
  };
  const importing = vm.runInContext("importNotes(file)", context);
  elements.get("#notes").value = "Newer edits";
  elements.get("#notes").listeners.input();
  finishRead(Buffer.from("Older notes"));
  await importing;
  assert.equal(elements.get("#notes").value, "Newer edits");
  assert.match(elements.get("#upload-status").textContent, /canceled/);
});

test("PDF extraction fits complete pages and rejects an oversized explicit range", async () => {
  const { context } = createApp();
  const pages = ["a".repeat(10_000), "b".repeat(9_999), "c".repeat(50)];
  context.pdf = {
    async getPage(number) {
      return { async getTextContent() { return { items: [{ str: pages[number - 1] }] }; } };
    }
  };
  const partial = await vm.runInContext("extractPdfPages(pdf, 1, 3, true)", context);
  assert.equal(partial.lastPage, 2);
  assert.equal(partial.text.length, 20_000);
  const selected = await vm.runInContext("extractPdfPages(pdf, 3, 3, false)", context);
  assert.equal(selected.text, pages[2]);
  await assert.rejects(vm.runInContext("extractPdfPages(pdf, 1, 3, false)", context), /smaller page range/);
  pages[0] = "x".repeat(20_001);
  await assert.rejects(vm.runInContext("extractPdfPages(pdf, 1, 1, true)", context), /copy part/);
});

test("an oversized first PDF page still offers page selection", async () => {
  const { context, elements } = createApp();
  context.file = textFile("large.pdf", "placeholder");
  vm.runInContext(`extractFileText = async () => {
    const error = new RangeError("Choose a smaller page range");
    error.totalPages = 4;
    throw error;
  }`, context);
  await vm.runInContext("importNotes(file)", context);
  assert.equal(elements.get("#pdf-pages").hidden, false);
  assert.equal(elements.get("#pdf-end-page").value, 4);
  assert.match(elements.get("#form-error").textContent, /smaller page range/);
});
