import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getFirestore, doc, collection, setDoc, addDoc, deleteDoc, onSnapshot, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { firebaseConfig } from "./config.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const $ = id => document.getElementById(id);
const to64 = bytes => btoa(Array.from(new Uint8Array(bytes), b => String.fromCharCode(b)).join(""));
const from64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

// the keys stay in this browser and cannot be read out by scripts
const store = (mode, run) => new Promise((done, fail) => {
  const open = indexedDB.open("chatwave", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("keys");
  open.onsuccess = () => {
    const request = run(open.result.transaction("keys", mode).objectStore("keys"));
    request.onsuccess = () => done(request.result);
    request.onerror = () => fail(request.error);
  };
  open.onerror = () => fail(open.error);
});
const load = name => store("readonly", s => s.get(name));
const save = (name, value) => store("readwrite", s => s.put(value, name));

let uid, key, chats = [], current = null, linked = false, seenAlive = 0;
let stops = [], pageStop = null;

const link = () => doc(db, "links", uid);

async function open(data) {
  const bytes = from64(data);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12) }, key, bytes.slice(12));
  return JSON.parse(new TextDecoder().decode(plain));
}

async function command(value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key,
    new TextEncoder().encode(JSON.stringify(value))));
  const all = new Uint8Array(12 + sealed.length);
  all.set(iv); all.set(sealed, 12);
  await addDoc(collection(db, "links", uid, "up"), { data: to64(all) });
}

function element(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

const time = at => at ? new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";

function drawList() {
  $("list").replaceChildren(...chats.map(chat => {
    const row = element("button", "chat" + (chat.id === current ? " on" : ""));
    const mid = element("div", "mid");
    mid.append(element("div", "", chat.name), element("div", "dim", chat.last));
    const side = element("div");
    side.append(element("div", "dim", time(chat.at)));
    if (chat.unread && chat.id !== current) side.append(element("span", "badge", chat.unread));
    row.append(element("div", "face", chat.name.slice(0, 1).toUpperCase()), mid, side);
    row.onclick = () => show(chat.id);
    return row;
  }));
  const chat = chats.find(c => c.id === current);
  $("title").textContent = chat ? chat.name : "";
}

function show(id) {
  current = id;
  $("app").classList.add("open");
  $("send").hidden = false;
  $("messages").replaceChildren();
  drawList();
  if (pageStop) pageStop();
  let newest = null;
  pageStop = onSnapshot(doc(db, "links", uid, "down", "m_" + id), async snap => {
    if (!snap.exists() || current !== id) return;
    const list = await open(snap.data().data);
    if (current !== id) return;
    const box = $("messages");
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 80 || newest === null;
    box.replaceChildren(...list.map(m => {
      const bubble = element("div", "msg" + (m.mine ? " mine" : ""));
      if (m.who && !m.mine) bubble.append(element("div", "who", m.who));
      bubble.append(element("span", "", m.text), element("time", "", time(m.at)));
      return bubble;
    }));
    const last = list.at(-1);
    if (atEnd) box.scrollTop = box.scrollHeight;
    if (last && last.id !== newest && !document.hidden) command({ do: "read", chat: id });
    newest = last ? last.id : "";
  });
}

function connected() {
  linked = true;
  seenAlive = Date.now();
  $("pair").hidden = true;
  $("app").hidden = false;
  stops.push(onSnapshot(doc(db, "links", uid, "down", "chats"), async snap => {
    if (!snap.exists()) return;
    chats = await open(snap.data().data);
    drawList();
  }));
  let first = true;
  stops.push(onSnapshot(doc(db, "links", uid, "down", "alive"), snap => {
    // the saved value may be old, so judge it by its own time once and by arrival afterwards
    const at = snap.data()?.time?.toMillis() ?? 0;
    if (first) seenAlive = at; else if (at) seenAlive = Date.now();
    first = false;
    checkAlive();
  }));
}

function checkAlive() { $("status").hidden = !linked || Date.now() - seenAlive < 150000; }
setInterval(checkAlive, 15000);

async function reset() {
  stops.forEach(stop => stop());
  if (pageStop) pageStop();
  await save("key", null);
  location.reload();
}

async function newCode() {
  $("error").textContent = "";
  try {
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const code = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => letters[b % 32]).join("");
    await save("pair", pair.privateKey);
    const old = $("code").textContent.replace(" ", "");
    if (/^[A-Z2-9]{8}$/.test(old)) await deleteDoc(doc(db, "pairs", old)).catch(() => {});
    const device = /Windows/.test(navigator.userAgent) ? "Windows computer" : /Android/.test(navigator.userAgent) ? "Android browser"
      : /iPhone|iPad/.test(navigator.userAgent) ? "iPhone browser" : /Mac/.test(navigator.userAgent) ? "Mac computer" : "Computer";
    await setDoc(doc(db, "pairs", code), { web: uid, name: device,
      key: to64(await crypto.subtle.exportKey("spki", pair.publicKey)), time: serverTimestamp() });
    $("code").textContent = code.slice(0, 4) + " " + code.slice(4);
  } catch (e) {
    $("error").textContent = "Could not make a code: " + e.message;
  }
}

async function phoneKey(text) {
  const mine = await load("pair");
  const theirs = await crypto.subtle.importKey("spki", from64(text), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const secret = await crypto.subtle.deriveBits({ name: "ECDH", public: theirs }, mine, 256);
  const hash = await crypto.subtle.digest("SHA-256", secret);
  return crypto.subtle.importKey("raw", hash, "AES-GCM", false, ["encrypt", "decrypt"]);
}

$("send").onsubmit = async e => {
  e.preventDefault();
  const text = $("text").value.trim();
  if (!text || !current) return;
  $("text").value = "";
  try { await command({ do: "send", chat: current, text }); }
  catch { $("text").value = text; }
};
$("text").onkeydown = e => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("send").requestSubmit(); }
};
$("back").onclick = () => { $("app").classList.remove("open"); current = null; if (pageStop) pageStop(); drawList(); };
$("again").onclick = newCode;
$("logout").onclick = async () => {
  linked = false;
  const names = ["chats", "alive", ...chats.map(c => "m_" + c.id)];
  await Promise.allSettled(names.map(n => deleteDoc(doc(db, "links", uid, "down", n))));
  await deleteDoc(link()).catch(() => {});
  await reset();
};

try {
  uid = (await signInAnonymously(auth)).user.uid;
  key = await load("key");
  let asked = false;
  onSnapshot(link(), async snap => {
    if (snap.metadata.fromCache) return;
    if (snap.exists()) {
      if (linked) return;
      if (!key) { key = await phoneKey(snap.data().key); await save("key", key); }
      connected();
    } else if (linked) {
      linked = false;
      await reset(); // logged out from the phone
    } else if (!asked) {
      asked = true;
      key = null;
      await save("key", null);
      await newCode();
    }
  }, e => { $("error").textContent = "Publish the new Firestore rules. " + e.code; });
} catch (e) {
  $("error").textContent = "Turn on Anonymous sign-in in Firebase. " + e.message;
}
