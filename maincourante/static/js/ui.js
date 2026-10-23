// Outils d'interface. Tout le contenu passe par textContent (jamais
// innerHTML avec des donnees) : aucune injection possible.

export function h(tag, attrs, ...enfants) {
    const el = document.createElement(tag);
    if (attrs) {
        for (const [k, v] of Object.entries(attrs)) {
            if (k.startsWith("aria-") && typeof v === "boolean") { el.setAttribute(k, String(v)); continue; }
            if (v === null || v === undefined || v === false) continue;
            if (k === "class") el.className = v;
            else if (k === "dataset") Object.assign(el.dataset, v);
            else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
            else if (k === "value") el.value = v;
            else if (k === "checked") el.checked = !!v;
            else if (v === true) el.setAttribute(k, "");
            else el.setAttribute(k, v);
        }
    }
    ajouter(el, enfants);
    return el;
}

function ajouter(el, enfants) {
    for (const e of enfants) {
        if (e === null || e === undefined || e === false) continue;
        if (Array.isArray(e)) ajouter(el, e);
        else el.append(e instanceof Node ? e : document.createTextNode(String(e)));
    }
}

export const icone = (nom) => h("i", { class: "bi bi-" + nom, "aria-hidden": "true" });

export function vider(el, ...enfants) {
    el.replaceChildren();
    ajouter(el, enfants);
    return el;
}

// ── Toasts ──────────────────────────────────────────────────────────────

export function toast(message, type = "info", action = null) {
    const cont = document.getElementById("toast-container");
    const icones = { success: "check-circle-fill", error: "exclamation-octagon-fill",
                     warning: "exclamation-triangle-fill", info: "info-circle-fill" };
    const el = h("div", { class: "toast toast-" + type, role: "status" },
        icone(icones[type] || icones.info), h("span", null, message));
    if (action) el.append(h("button", { type: "button", onclick: () => { action.faire(); fermer(); } }, action.libelle));
    cont.append(el);
    requestAnimationFrame(() => el.classList.add("show"));
    const fermer = () => { el.classList.remove("show"); setTimeout(() => el.remove(), 250); };
    setTimeout(fermer, action ? 6000 : 3500);
}

// ── Feuilles (fenetres montant du bas) ──────────────────────────────────

export function feuille(titre, contenu, { onfermer } = {}) {
    const racine = document.getElementById("feuilles");
    const corps = h("div", { class: "feuille", role: "dialog", "aria-modal": "true", "aria-label": titre });
    const fond = h("div", { class: "feuille-fond" }, corps);
    const fermer = () => {
        fond.remove();
        document.removeEventListener("keydown", echap);
        if (onfermer) onfermer();
    };
    const echap = (e) => { if (e.key === "Escape") fermer(); };
    corps.append(h("div", { class: "feuille-titre" }, h("span", null, titre),
        h("button", { type: "button", class: "fermer", "aria-label": "Fermer", onclick: fermer }, icone("x-lg"))));
    corps.append(typeof contenu === "function" ? contenu(fermer) : contenu);
    fond.addEventListener("click", (e) => { if (e.target === fond) fermer(); });
    document.addEventListener("keydown", echap);
    racine.append(fond);
    const premier = corps.querySelector("input, textarea, select");
    if (premier && !premier.dataset.pasFocus) setTimeout(() => premier.focus(), 50);
    return fermer;
}

export function confirmer(titre, message, { libelle = "Confirmer", danger = false } = {}) {
    return new Promise((resoudre) => {
        let reponse = false;
        feuille(titre, (fermer) => h("div", null,
            h("p", { class: "mb" }, message),
            h("div", { class: "rangee-btn" },
                h("button", { type: "button", class: "btn btn-outline", onclick: fermer }, "Annuler"),
                h("button", { type: "button", class: "btn " + (danger ? "btn-red" : "btn-primary"),
                              onclick: () => { reponse = true; fermer(); } }, libelle))),
            { onfermer: () => resoudre(reponse) });
    });
}

// ── Champs ──────────────────────────────────────────────────────────────

export function champ(libelle, input, { requis = false, facultatif = false, aide = null } = {}) {
    const id = input.id || (input.id = "c" + Math.random().toString(36).slice(2, 9));
    return h("div", { class: "field" },
        h("label", { class: "label", for: id }, libelle,
            requis ? h("span", { class: "req" }, " *") : null,
            facultatif ? h("span", { class: "facultatif" }, " (facultatif)") : null),
        input,
        aide ? h("div", { class: "aide" }, aide) : null);
}

export function segments(options, valeur, onchange, classe = "") {
    const el = h("div", { class: "segments " + classe, role: "group" });
    const maj = (v) => el.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.v === v));
    for (const [v, libelle] of options) {
        el.append(h("button", { type: "button", dataset: { v }, "aria-pressed": v === valeur,
            onclick: () => { maj(v); onchange(v); } }, libelle));
    }
    el.majValeur = maj;
    return el;
}

export function interrupteur(libelle, sous, coche, onchange) {
    const input = h("input", { type: "checkbox", checked: coche, onchange: () => onchange(input.checked) });
    const el = h("label", { class: "bascule" },
        h("span", { class: "bascule-texte" }, libelle, sous ? h("small", null, sous) : null),
        h("span", { class: "interrupteur" }, input, h("span")));
    el.input = input;
    return el;
}

// ── Listes de boutons ───────────────────────────────────────────────────

// Un seul choix ; toucher le bouton actif le desactive.
export function choixUnique(options, valeur, onchange, classe = "") {
    const el = h("div", { class: "chips" });
    const maj = (v) => el.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", c.dataset.v === v));
    for (const [v, lib] of options) {
        el.append(h("button", { type: "button", class: "chip " + classe, dataset: { v }, "aria-pressed": v === valeur,
            onclick: () => { const nv = el.querySelector(`[data-v="${CSS.escape(v)}"]`).getAttribute("aria-pressed") === "true" ? "" : v; maj(nv); onchange(nv); } }, lib));
    }
    el.majValeur = maj;
    return el;
}

export function choixMultiples(options, valeurs, onchange, classe = "") {
    const choisis = new Set(valeurs || []);
    const el = h("div", { class: "chips" });
    const toutes = [...new Set([...options, ...(valeurs || [])])];
    for (const v of toutes) {
        el.append(h("button", { type: "button", class: "chip " + classe, "aria-pressed": choisis.has(v), dataset: { v }, onclick: (e) => {
            if (choisis.has(v)) choisis.delete(v); else choisis.add(v);
            e.currentTarget.setAttribute("aria-pressed", choisis.has(v));
            vibrer();
            onchange(toutes.filter((x) => choisis.has(x)));
        } }, v));
    }
    el.majValeur = (vals) => {
        choisis.clear();
        (vals || []).forEach((x) => choisis.add(x));
        el.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", choisis.has(c.dataset.v)));
    };
    return el;
}

// Choix multiple avec quantite : valeur [[option, quantite], ...]. Un
// toucher choisit (x1), + et - ajustent, - a 1 retire.
export function choixQuantites(options, valeurs, onchange) {
    const qte = new Map((valeurs || []).map(([o, q]) => [o, q]));
    const toutes = [...new Set([...options, ...qte.keys()])];
    const el = h("div", { class: "chips" });
    const envoyer = () => onchange(toutes.filter((o) => qte.has(o)).map((o) => [o, qte.get(o)]));
    const dessiner = () => vider(el, toutes.map((o) => {
        const q = qte.get(o);
        const changer = (delta) => {
            const n = (qte.get(o) || 0) + delta;
            if (n <= 0) qte.delete(o); else qte.set(o, Math.min(999, n));
            vibrer();
            dessiner();
            envoyer();
        };
        if (!q) return h("button", { type: "button", class: "chip", "aria-pressed": false, onclick: () => changer(1) }, o);
        return h("span", { class: "chip chip-qte", "aria-pressed": true },
            h("button", { type: "button", class: "chip-qte-moins", "aria-label": `Retirer un ${o}`, onclick: () => changer(-1) }, "−"),
            h("span", null, o, h("b", null, ` ×${q}`)),
            h("button", { type: "button", class: "chip-qte-plus", "aria-label": `Ajouter un ${o}`, onclick: () => changer(1) }, "+"));
    }));
    dessiner();
    el.majValeur = (vals) => {
        qte.clear();
        (vals || []).forEach(([o, q]) => qte.set(o, q));
        dessiner();
    };
    return el;
}

// ── Dates et heures (heure locale du telephone) ─────────────────────────

const deux = (n) => String(n).padStart(2, "0");

export function maintenantLocal() {
    const d = new Date();
    return `${d.getFullYear()}-${deux(d.getMonth() + 1)}-${deux(d.getDate())}T${deux(d.getHours())}:${deux(d.getMinutes())}`;
}

export const aujourdhui = () => maintenantLocal().slice(0, 10);

// Une heure saisie seule est rattachee au jour le plus vraisemblable : on ne
// note pas d'evenement plus de 6 h dans le futur (passage de minuit).
export function combinerHeure(hhmm, reference) {
    if (!hhmm) return "";
    const base = new Date((reference || maintenantLocal()).slice(0, 10) + "T" + hhmm);
    const now = Date.now();
    if (base.getTime() - now > 6 * 3600e3) base.setDate(base.getDate() - 1);
    else if (now - base.getTime() > 18 * 3600e3 && !reference) base.setDate(base.getDate() + 1);
    return `${base.getFullYear()}-${deux(base.getMonth() + 1)}-${deux(base.getDate())}T${hhmm}`;
}

export const heureDe = (dh) => (dh ? dh.slice(11, 16) : "");
export const heureCourte = (dh) => {
    if (!dh) return "";
    const [hh, mm] = dh.slice(11, 16).split(":");
    return `${Number(hh)}h${mm}`;
};
export const dateFr = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "");

export function age(naissance, jour) {
    if (!naissance || naissance.length !== 10) return null;
    const n = new Date(naissance + "T12:00");
    const j = jour ? new Date(jour.slice(0, 10) + "T12:00") : new Date();
    if (isNaN(n) || isNaN(j)) return null;
    let a = j.getFullYear() - n.getFullYear();
    if (j.getMonth() < n.getMonth() || (j.getMonth() === n.getMonth() && j.getDate() < n.getDate())) a--;
    return a >= 0 && a < 130 ? a : null;
}

// Saisie JJ/MM/AAAA au clavier numerique -> AAAA-MM-JJ
export function masqueDate(input, onvalide) {
    input.setAttribute("inputmode", "numeric");
    input.setAttribute("placeholder", "JJ/MM/AAAA");
    input.setAttribute("maxlength", "10");
    input.addEventListener("input", () => {
        const chiffres = input.value.replace(/\D/g, "").slice(0, 8);
        let v = chiffres;
        if (chiffres.length > 4) v = `${chiffres.slice(0, 2)}/${chiffres.slice(2, 4)}/${chiffres.slice(4)}`;
        else if (chiffres.length > 2) v = `${chiffres.slice(0, 2)}/${chiffres.slice(2)}`;
        input.value = v;
        if (chiffres.length === 8) {
            const iso = `${chiffres.slice(4)}-${chiffres.slice(2, 4)}-${chiffres.slice(0, 2)}`;
            const d = new Date(iso + "T12:00");
            const ok = !isNaN(d) && d.getDate() === Number(chiffres.slice(0, 2)) && d.getFullYear() >= 1900 && d <= new Date();
            input.classList.toggle("erreur", !ok);
            if (ok) onvalide(iso);
        } else {
            input.classList.remove("erreur");
            if (chiffres.length === 0) onvalide("");
        }
    });
}

export function dureeDepuis(dh) {
    if (!dh) return "";
    const min = Math.max(0, Math.floor((Date.now() - new Date(dh).getTime()) / 60000));
    return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${deux(min % 60)}`;
}

export const nomComplet = (d) => [d.prenom, (d.nom || "").toUpperCase()].filter(Boolean).join(" ");

export function debounce(f, ms) {
    let t;
    const g = (...a) => { clearTimeout(t); t = setTimeout(() => f(...a), ms); };
    g.maintenant = (...a) => { clearTimeout(t); f(...a); };
    return g;
}

export function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const x = [...b].map((n) => n.toString(16).padStart(2, "0")).join("");
    return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

export function vibrer() { if (navigator.vibrate) navigator.vibrate(15); }
