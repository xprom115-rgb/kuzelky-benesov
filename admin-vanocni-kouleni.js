import { db, auth } from "./firebase-config.js";
import {
  doc, getDoc, setDoc, collection, onSnapshot, deleteDoc,
  serverTimestamp, writeBatch, updateDoc
} from "https://www.gstatic.com/firebasejs/10.7.0/firebase-firestore.js";
import {
  signInWithEmailAndPassword, onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/10.7.0/firebase-auth.js";

const ADMIN_UID = "x2WyPjWjLEb7LqQHgNYA41aIe7I2";
const $ = id => document.getElementById(id);
const configRef = doc(db, "vanocni_kouleni", "config");
const login = $("admin-login"), panel = $("admin-panel"), eventsEl = $("vk-events");
const list = $("vk-list"), filter = $("vk-filter"), msg = $("vk-message");
let reservations = [], results = [], stopReservations = null, stopResults = null;
// Export povolíme až po úspěšném načtení výsledků z Firestore.
let resultsLoaded = false;

const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const fmt = iso => { if (!iso) return ""; const [y,m,d] = iso.split("-"); return `${d}.${m}.${y}`; };
const nameKey = name => String(name || "").trim().toLocaleLowerCase("cs").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const isCurrentAdmin = () => auth.currentUser?.uid === ADMIN_UID;
function errorText(prefix, error) {
  return `${prefix}: ${error?.code || "neznámá-chyba"} – ${error?.message || "bez popisu"}`;
}

function eventRow(e={type:"pre",label:"Předehrávka",date:"",from:"16:00",to:"20:00"}, removable=true) {
  const row = document.createElement("div"); row.className = "event-row";
  row.innerHTML = `<label>Typ<select class="e-type"><option value="main" ${e.type==="main"?"selected":""}>Hlavní turnaj</option><option value="pre" ${e.type==="pre"?"selected":""}>Předehrávka</option></select></label><label>Popisek<input class="e-label" value="${esc(e.label)}"></label><label>Datum<input class="e-date" type="date" value="${esc(e.date)}"></label><label>Čas od–do<div><input class="e-from" type="time" value="${esc(e.from)}"> <input class="e-to" type="time" value="${esc(e.to)}"></div></label>${removable?'<button class="btn danger remove" type="button">Odebrat</button>':'<span></span>'}`;
  row.querySelector(".remove")?.addEventListener("click", () => row.remove());
  eventsEl.appendChild(row);
}
function readEvents() {
  return [...eventsEl.querySelectorAll(".event-row")].map(r => ({
    type:r.querySelector(".e-type").value,
    label:r.querySelector(".e-label").value.trim(),
    date:r.querySelector(".e-date").value,
    from:r.querySelector(".e-from").value,
    to:r.querySelector(".e-to").value
  })).filter(e => e.date && e.from && e.to);
}
async function loadConfig() {
  const snap = await getDoc(configRef), c = snap.exists() ? snap.data() : {};
  $("vk-title").value = c.title || "Vánoční koulení";
  $("vk-pdf").value = c.invitationPdf || "";
  $("vk-published").checked = !!c.published;
  $("vk-open").checked = !!c.registrationOpen;
  eventsEl.innerHTML = "";
  (c.events?.length ? c.events : [{type:"main",label:"Hlavní turnaj",date:"",from:"09:00",to:"18:00"}]).forEach((e,i)=>eventRow(e,i>0));
  renderFilter(c.events || []);
}
function renderFilter(events) {
  filter.innerHTML = '<option value="">Všechny termíny</option>' + events.map(e => `<option value="${e.type}-${e.date}">${esc(e.label)} – ${fmt(e.date)}</option>`).join("");
  renderList();
}
function renderList() {
  const f = filter.value;
  const rows = (f ? reservations.filter(r=>r.data.eventId===f) : reservations)
    .sort((a,b)=>`${a.data.date}${a.data.start}${a.data.lane}`.localeCompare(`${b.data.date}${b.data.start}${b.data.lane}`));
  list.innerHTML = rows.length ? rows.map(r => {
    const type = r.data.playerType || "unregistered";
    const gender = r.data.gender || "men";
    return `<div class="admin-reservation-row" data-id="${r.id}"><div class="reservation-main"><strong>${fmt(r.data.date)} ${esc(r.data.start)}</strong> – dráha ${r.data.lane} – <strong>${esc(r.data.name)}</strong><div class="reservation-meta"><label>Typ hráče<select class="edit-type"><option value="registered" ${type==="registered"?"selected":""}>Registrovaný</option><option value="unregistered" ${type==="unregistered"?"selected":""}>Neregistrovaný</option></select></label><label>Kategorie<select class="edit-gender"><option value="men" ${gender==="men"?"selected":""}>Muži</option><option value="women" ${gender==="women"?"selected":""}>Ženy</option></select></label><button class="btn primary save-player" type="button">Uložit kategorii</button></div></div><button class="btn danger delete-player" type="button">Smazat hráče i výsledek</button></div>`;
  }).join("") : "<p><em>Žádné registrace.</em></p>";
  list.querySelectorAll(".save-player").forEach(b => b.onclick = () => savePlayerCategory(b.closest("[data-id]")));
  list.querySelectorAll(".delete-player").forEach(b => b.onclick = () => removeReservation(b.closest("[data-id]").dataset.id));
}
async function savePlayerCategory(row) {
  if (!isCurrentAdmin()) return msg.textContent = `Přihlášené UID není administrátor: ${auth.currentUser?.uid || "bez přihlášení"}`;
  const id = row.dataset.id;
  const playerType = row.querySelector(".edit-type").value;
  const gender = row.querySelector(".edit-gender").value;
  try {
    await updateDoc(doc(db,"vanocni_kouleni_reservations",id), { playerType, gender });
    if (results.some(r=>r.id===id)) {
      await updateDoc(doc(db,"vanocni_kouleni_results",id), { playerType, gender, updatedAt:serverTimestamp() });
    }
    msg.textContent = "Kategorie hráče byla uložena.";
  } catch (e) { msg.textContent = errorText("Uložení kategorie se nepodařilo", e); }
}
async function removeReservation(id) {
  if (!isCurrentAdmin()) return msg.textContent = `Přihlášené UID není administrátor: ${auth.currentUser?.uid || "bez přihlášení"}`;
  if (!confirm("Opravdu smazat hráče, rezervaci i případný výsledek?")) return;
  const r = reservations.find(x=>x.id===id)?.data;
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db,"vanocni_kouleni_reservations",id));
    batch.delete(doc(db,"vanocni_kouleni_results",id));
    if (r?.name) batch.delete(doc(db,"vanocni_kouleni_names",nameKey(r.name)));
    await batch.commit();
    msg.textContent = "Hráč, rezervace i případný výsledek byly smazány.";
  } catch (e) { msg.textContent = errorText("Smazání se nepodařilo", e); }
}

const scoreType=$("score-player-type"), scoreGender=$("score-gender"), scorePlayer=$("score-player");
const scoreMsg=$("score-message"), scorePrint=$("score-results-print");
function resultMap(){ return new Map(results.map(r=>[r.id,r.data])); }
function renderScorePlayers() {
  const done=resultMap(), type=scoreType.value, gender=scoreGender.value;
  const pending=reservations.filter(r=>!r.data.blocked && (r.data.playerType||"unregistered")===type && (r.data.gender||"men")===gender && !done.has(r.id)).sort((a,b)=>a.data.name.localeCompare(b.data.name,"cs"));
  scorePlayer.innerHTML=pending.length?pending.map(r=>`<option value="${r.id}">${esc(r.data.name)} – ${fmt(r.data.date)} ${esc(r.data.start)}, dráha ${r.data.lane}</option>`).join(""):"<option value=\"\">V této kategorii není nikdo bez výsledku</option>";
  $("score-pending").innerHTML=`<p class="small">Čeká na výsledek: <strong>${pending.length}</strong></p>`;
}
function sortedResults(type,gender){return results.map(r=>({id:r.id,...r.data})).filter(r=>r.playerType===type&&r.gender===gender).sort((a,b)=>b.pins-a.pins||a.zeros-b.zeros||b.hundreds-a.hundreds||a.name.localeCompare(b.name,"cs"));}
function renderScoreResults(){
  const groups=[["registered","men"],["registered","women"],["unregistered","men"],["unregistered","women"]];
  scorePrint.innerHTML=`<h1>Vánoční koulení – výsledková listina</h1>`+groups.map(([type,gender])=>{const rows=sortedResults(type,gender);const title=`${type==="registered"?"Registrovaní":"Neregistrovaní"} – ${gender==="men"?"muži":"ženy"}`;return `<section class="score-group"><h3>${title}</h3>${rows.length?`<table class="score-table"><thead><tr><th>Poř.</th><th>Jméno</th><th>Kuželky</th><th>Nuly</th><th>Hodovky</th><th class="screen-only">Akce</th></tr></thead><tbody>${rows.map((r,i)=>`<tr><td>${i+1}</td><td>${esc(r.name)}</td><td>${r.pins}</td><td>${r.zeros}</td><td>${r.hundreds}</td><td class="screen-only"><button type="button" class="btn danger" data-score-del="${r.id}">Smazat výsledek</button></td></tr>`).join("")}</tbody></table>`:"<p><em>Zatím bez výsledků.</em></p>"}</section>`;}).join("");
  scorePrint.querySelectorAll("[data-score-del]").forEach(b=>b.onclick=async()=>{if(confirm("Smazat výsledek a vrátit hráče mezi čekající?"))await deleteDoc(doc(db,"vanocni_kouleni_results",b.dataset.scoreDel));});
}
async function saveScore(){
  const id=scorePlayer.value, r=reservations.find(x=>x.id===id)?.data;
  const pins=Number($("score-pins").value), zeros=Number($("score-zeros").value), hundreds=Number($("score-hundreds").value);
  if(!r) return scoreMsg.textContent="Vyberte hráče bez výsledku.";
  if(!Number.isInteger(pins)||pins<0||!Number.isInteger(zeros)||zeros<0||!Number.isInteger(hundreds)||hundreds<0) return scoreMsg.textContent="Všechny tři výsledky musí být celá nezáporná čísla.";
  try {
    await setDoc(doc(db,"vanocni_kouleni_results",id),{reservationId:id,name:r.name,playerType:r.playerType,gender:r.gender,pins,zeros,hundreds,updatedAt:serverTimestamp()},{merge:false});
    $("score-pins").value=""; $("score-zeros").value=""; $("score-hundreds").value="";
    scoreMsg.textContent=`Výsledek hráče ${r.name} byl uložen.`;
  } catch(e) { scoreMsg.textContent=errorText("Uložení výsledku se nepodařilo",e); }
}
async function saveConfig(){
  const events=readEvents(); if(!events.length) return msg.textContent="Zadejte alespoň jeden termín.";
  try { await setDoc(configRef,{title:$("vk-title").value.trim()||"Vánoční koulení",invitationPdf:$("vk-pdf").value.trim(),published:$("vk-published").checked,registrationOpen:$("vk-open").checked,events,updatedAt:serverTimestamp()},{merge:false}); msg.textContent="Nastavení bylo uloženo."; renderFilter(events); }
  catch(e){msg.textContent=errorText("Uložení nastavení se nepodařilo",e);}
}
// Trvalý archiv: pouze čte již načtené výsledky a stáhne lokální JSON.
function exportResults2026() {
  const status = $("score-export-message");
  if (!isCurrentAdmin()) { status.textContent = "Export je dostupný pouze administrátorovi."; return; }
  if (!resultsLoaded) { status.textContent = "Výsledky ještě nejsou načtené. Počkejte nebo stránku obnovte."; return; }
  if (!results.length) { status.textContent = "Ve Firestore nejsou žádné výsledky. Prázdný archiv nebyl vytvořen."; return; }
  const archive = {
    event: "Vánoční koulení", year: 2026,
    exportedAt: new Date().toISOString(),
    count: results.length,
    results: results.map(({id, data}) => ({
      id, reservationId: data.reservationId ?? id,
      name: data.name ?? "", playerType: data.playerType ?? "",
      gender: data.gender ?? "", pins: data.pins,
      zeros: data.zeros, hundreds: data.hundreds
    }))
  };
  const blob = new Blob([JSON.stringify(archive, null, 2)], {type: "application/json;charset=utf-8"});
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = "vanocni-kouleni-2026.json";
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  status.textContent = `Připraven archiv ${archive.count} výsledků. Zkontrolujte stažený soubor.`;
}
function startListeners(){
  stopReservations?.(); stopResults?.();
  resultsLoaded = false;
  stopReservations=onSnapshot(collection(db,"vanocni_kouleni_reservations"),snap=>{reservations=snap.docs.map(d=>({id:d.id,data:d.data()}));renderList();renderScorePlayers();},e=>msg.textContent=errorText("Registrace nelze načíst",e));
  stopResults=onSnapshot(collection(db,"vanocni_kouleni_results"),snap=>{results=snap.docs.map(d=>({id:d.id,data:d.data()}));resultsLoaded=true;renderScorePlayers();renderScoreResults();},e=>{resultsLoaded=false;scoreMsg.textContent=errorText("Výsledky nelze načíst",e);});
}

$("vk-add-pre").onclick=()=>eventRow(); $("vk-save").onclick=saveConfig; $("vk-refresh").onclick=loadConfig; filter.onchange=renderList;
scoreType.onchange=renderScorePlayers; scoreGender.onchange=renderScorePlayers; $("score-save").onclick=saveScore; $("score-print").onclick=()=>window.print(); $("score-export-2026").onclick=exportResults2026;
$("admin-login-btn").onclick=async()=>{try{await signInWithEmailAndPassword(auth,$("admin-email").value.trim(),$("admin-pass").value);}catch(e){$("admin-login-msg").textContent=errorText("Přihlášení selhalo",e);}};
$("admin-logout-btn").onclick=()=>signOut(auth);
onAuthStateChanged(auth,user=>{
  login.hidden=!!user; panel.hidden=!user;
  if(user){ $("admin-session").textContent=`Přihlášené UID: ${user.uid}${user.uid===ADMIN_UID?" (admin)":" (není povolený admin)"}`; loadConfig(); startListeners(); }
  else { stopReservations?.(); stopResults?.(); resultsLoaded=false; results=[]; }
});
