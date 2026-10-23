// Signature au doigt. Le trace est garde en vecteurs (points entiers) :
// leger, net a l'impression, et verifiable par le serveur.

import { h, icone } from "./ui.js";

export function zoneSignature() {
    const canvas = h("canvas");
    const effacer = h("button", { type: "button", class: "sig-effacer" }, icone("eraser"), " Effacer");
    const boite = h("div", { class: "sig-box" }, canvas, h("div", { class: "sig-ligne" }), effacer);
    const traits = [];
    let courant = null;
    let ctx = null;
    let echelle = 1;

    function dimensionner() {
        const r = canvas.getBoundingClientRect();
        if (!r.width) return;
        echelle = window.devicePixelRatio || 1;
        canvas.width = Math.round(r.width * echelle);
        canvas.height = Math.round(r.height * echelle);
        ctx = canvas.getContext("2d");
        ctx.lineWidth = 2.6 * echelle;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.strokeStyle = "#0f172a";
        redessiner();
    }

    function redessiner() {
        if (!ctx) return;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        for (const t of traits) {
            ctx.beginPath();
            ctx.moveTo(t[0] * echelle, t[1] * echelle);
            for (let i = 2; i < t.length; i += 2) ctx.lineTo(t[i] * echelle, t[i + 1] * echelle);
            if (t.length === 2) ctx.lineTo(t[0] * echelle + 0.1, t[1] * echelle);
            ctx.stroke();
        }
    }

    function point(e) {
        const r = canvas.getBoundingClientRect();
        return [Math.round(Math.min(Math.max(e.clientX - r.left, 0), r.width)),
                Math.round(Math.min(Math.max(e.clientY - r.top, 0), r.height))];
    }

    canvas.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        canvas.setPointerCapture(e.pointerId);
        if (!ctx) dimensionner();
        courant = point(e);
        traits.push(courant);
        redessiner();
    });
    canvas.addEventListener("pointermove", (e) => {
        if (!courant) return;
        let evts = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
        if (!evts.length) evts = [e];
        for (const ev of evts) {
            const [x, y] = point(ev);
            const n = courant.length;
            // Point ignore s'il est trop proche du precedent : trace plus leger
            if (Math.abs(x - courant[n - 2]) + Math.abs(y - courant[n - 1]) < 2) continue;
            courant.push(x, y);
        }
        redessiner();
    });
    const fin = () => { courant = null; };
    canvas.addEventListener("pointerup", fin);
    canvas.addEventListener("pointercancel", fin);
    effacer.addEventListener("click", () => { traits.length = 0; redessiner(); });

    new ResizeObserver(dimensionner).observe(canvas);

    boite.vide = () => traits.length === 0;
    boite.valeur = () => {
        if (!traits.length) return null;
        const r = canvas.getBoundingClientRect();
        return { l: Math.max(50, Math.round(r.width)), h: Math.max(50, Math.round(r.height)),
                 t: traits.slice(0, 300).map((t) => t.slice(0, 4000)) };
    };
    return boite;
}

// Apercu SVG d'une signature enregistree
export function apercuSignature(sig, classe = "sig-apercu") {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", classe);
    if (!sig) return svg;
    svg.setAttribute("viewBox", `0 0 ${sig.l} ${sig.h}`);
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    const d = sig.t.map((t) => {
        const pts = [];
        for (let i = 0; i < t.length; i += 2) pts.push(`${t[i]} ${t[i + 1]}`);
        if (pts.length === 1) pts.push(pts[0]);
        return "M" + pts.join(" L");
    }).join(" ");
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
    return svg;
}
