// Restaurant mode page (runs in a sandboxed renderer; talks only to window.aharosMode). V6 increment 16.
"use strict";

const $ = (id) => document.getElementById(id);

function setError(msg) {
  $("error").textContent = msg || "";
  $("error").hidden = !msg;
}

async function choose(choice) {
  setError("");
  for (const b of document.querySelectorAll("button")) b.disabled = true;
  try {
    const r = await window.aharosMode.choose(choice);
    if (!r || !r.ok) setError((r && r.message) || "That did not work. Check the address and try again.");
  } catch (e) {
    setError("That did not work. Try again.");
  } finally {
    for (const b of document.querySelectorAll("button")) b.disabled = false;
  }
}

window.aharosMode.info().then((info) => {
  $("text-local").textContent = info.text.local;
  $("text-cloud").textContent = info.text.cloud;
  $("text-switching").textContent = info.text.switching;
  if (!info.firstRun) {
    $("title").textContent = "Restaurant mode";
    $("current").hidden = false;
    $("current").textContent = info.mode === "cloud" ? `This computer is connected to ${info.origin}.` : "This computer runs its own local restaurant.";
    if (info.origin) $("cloud-origin").value = info.origin;
  }
});

$("choose-local").addEventListener("click", () => void choose({ mode: "local" }));
$("choose-cloud").addEventListener("click", () => {
  $("cloud-form").hidden = false;
  $("cloud-origin").focus();
});
$("cloud-form").addEventListener("submit", (e) => {
  e.preventDefault();
  void choose({ mode: "cloud", cloudOrigin: $("cloud-origin").value });
});
