// Etat local d'un poste et synchronisation avec le serveur.
//
// Chaque saisie est d'abord ecrite sur le telephone (IndexedDB) puis placee
// dans une file d'envoi. Un cycle envoie la file et ramene les modifications
// des autres en un seul aller-retour. Sans reseau, la file attend.

import { idb } from "./idb.js";
import { maintenantLocal, uuid } from "./ui.js";

export const RACINE = document.querySelector('meta[name="mc-racine"]').content;

export class ErreurApi extends Error {
    constructor(statut, message, raison) {
        super(message);
        this.statut = statut;
        this.raison = raison;
    }
}

export class HorsLigne extends Error {}

export async function appel(methode, chemin, corps) {
    const csrf = await idb.meta("csrf");
    const opts = { method: methode, credentials: "same-origin", headers: {} };
    if (corps instanceof FormData) opts.body = corps;
    else if (corps !== undefined) {
        opts.body = JSON.stringify(corps);
        opts.headers["Content-Type"] = "application/json";
    }
    if (methode !== "GET" && csrf) opts.headers["X-MC-CSRF"] = csrf;
    const ctrl = new AbortController();
    const minuterie = setTimeout(() => ctrl.abort(), corps instanceof FormData ? 60000 : 15000);
    opts.signal = ctrl.signal;
    let rep;
    try {
        rep = await fetch(RACINE + chemin, opts);
    } catch (e) {
        throw new HorsLigne("Pas de réseau");
    } finally {
        clearTimeout(minuterie);
    }
    let donnees = null;
    try { donnees = await rep.json(); } catch (e) { /* corps vide */ }
    if (!rep.ok) throw new ErreurApi(rep.status, (donnees && donnees.erreur) || `Erreur ${rep.status}`, donnees && donnees.raison);
    if (donnees && donnees.csrf) await idb.metaEcrire("csrf", donnees.csrf);
    return donnees;
}

const fusion = (base, ...patchs) => Object.assign({}, base, ...patchs);
let compteurSeq = 0;

export class Poste extends EventTarget {
    static async ouvrir(id) {
        const rec = await idb.lire("postes", id);
        if (!rec) return null;
        const p = new Poste(rec);
        for (const e of await idb.parPoste("elements", id)) p.elements.set(e.id, e);
        for (const ph of await idb.parPoste("photos", id)) p.photos.set(ph.id, ph);
        p.participants = (await idb.meta("participants:" + id)) || [];
        return p;
    }

    constructor(rec) {
        super();
        this.p = rec;
        this.id = rec.id;
        this.elements = new Map();
        this.photos = new Map();
        this.participants = [];
        this.etat = { code: "ok", attente: 0, message: "" };
        this.minuterie = null;
        this.enCours = false;
        this.relancer = false;
        this.actif = false;
    }

    // ── Lecture ─────────────────────────────────────────────────────────
    get d() { return this.p.donnees || {}; }
    get moi() { return this.p.moi || {}; }
    get estChef() { return this.moi.role === "chef"; }
    get verrouille() { return this.p.statut === "validee" || !!this.p.validation_locale; }
    get contexte() { return this.p.contexte || {}; }
    liste(type) {
        return [...this.elements.values()].filter((e) => e.type === type && !e.supprime);
    }
    interventions() {
        return this.liste("intervention").sort((a, b) => (a.donnees.h_arrivee || "").localeCompare(b.donnees.h_arrivee || ""));
    }
    evenements() {
        return this.liste("evenement").sort((a, b) => (a.donnees.h_debut || "").localeCompare(b.donnees.h_debut || ""));
    }
    membres() {
        return this.liste("membre").sort((a, b) => (a.donnees.nom || "").localeCompare(b.donnees.nom || "")
            || (a.donnees.prenom || "").localeCompare(b.donnees.prenom || ""));
    }
    photosDe(elementId) {
        return [...this.photos.values()].filter((ph) => ph.element_id === elementId && !ph.supprime);
    }

    // ── Ecriture locale + file d'envoi ──────────────────────────────────
    async _file(op) {
        op.op_id = uuid();
        compteurSeq += 1;
        await idb.ecrire("outbox", { op_id: op.op_id, poste_id: this.id, seq: Date.now() * 1000 + (compteurSeq % 1000), op });
        this.planifier(250);
    }

    _notifier(detail) {
        this.dispatchEvent(new CustomEvent("maj", { detail }));
    }

    async creer(type, champs) {
        if (this.verrouille) throw new Error("Main courante validée");
        const id = uuid();
        const t = new Date().toISOString();
        const el = {
            id, poste_id: this.id, type, numero: null, donnees: { ...champs }, base: {}, supprime: false,
            cree_le: t, cree_par: this.moi.personne || "", modifie_le: t, modifie_par: this.moi.personne || "",
            serveur: false,
        };
        this.elements.set(id, el);
        await idb.ecrire("elements", el);
        await this._file({ action: "creer", type, id, champs });
        this._notifier({ elements: [id] });
        return id;
    }

    async maj(type, id, champs) {
        if (this.verrouille) return;
        if (type === "poste") {
            this.p.donnees = fusion(this.p.donnees, champs);
            await idb.ecrire("postes", this.p);
            if (!this.p.cree_serveur) {
                // Pas encore cree sur le serveur : on complete la demande de creation
                this.p.creation.champs = fusion(this.p.creation.champs, champs);
                await idb.ecrire("postes", this.p);
                this._notifier({ poste: true });
                return;
            }
        } else {
            const el = this.elements.get(id);
            if (!el) return;
            el.donnees = fusion(el.donnees, champs);
            el.modifie_le = new Date().toISOString();
            await idb.ecrire("elements", el);
        }
        await this._file({ action: "maj", type, id: type === "poste" ? this.id : id, champs });
        this._notifier(type === "poste" ? { poste: true } : { elements: [id] });
    }

    async supprimer(type, id) {
        const el = this.elements.get(id);
        if (!el || this.verrouille) return;
        el.supprime = true;
        await idb.ecrire("elements", el);
        await this._file({ action: "supprimer", type, id });
        this._notifier({ elements: [id] });
    }

    async valider(champs) {
        await this._file({ action: "valider", type: "poste", id: this.id, champs });
        this.p.validation_locale = new Date().toISOString();
        this.p.donnees = fusion(this.p.donnees, champs);
        await idb.ecrire("postes", this.p);
        this._notifier({ poste: true });
    }

    async ajouterPhoto(elementId, blob) {
        const ph = { id: uuid(), poste_id: this.id, element_id: elementId, blob, envoyee: false,
                     supprime: false, cree_le: new Date().toISOString(), cree_par: this.moi.personne };
        this.photos.set(ph.id, ph);
        await idb.ecrire("photos", ph);
        this._notifier({ photos: [ph.id] });
        this.planifier(100);
        return ph.id;
    }

    async supprimerPhoto(photoId) {
        const ph = this.photos.get(photoId);
        if (!ph) return;
        if (ph.envoyee) await appel("POST", `/api/postes/${this.id}/photos/${photoId}/supprimer`);
        ph.supprime = true;
        if (!ph.envoyee) { this.photos.delete(photoId); await idb.effacer("photos", photoId); }
        else await idb.ecrire("photos", ph);
        this._notifier({ photos: [photoId] });
    }

    urlPhoto(ph) {
        if (ph.blob) {
            if (!ph._url) ph._url = URL.createObjectURL(ph.blob);
            return ph._url;
        }
        return `${RACINE}/api/postes/${this.id}/photos/${ph.id}`;
    }

    async enAttente() {
        const ops = await idb.parPoste("outbox", this.id);
        const photos = [...this.photos.values()].filter((p) => !p.envoyee && !p.supprime).length;
        return ops.length + photos + (this.p.cree_serveur ? 0 : 1);
    }

    // ── Synchronisation ─────────────────────────────────────────────────
    demarrer() {
        this.actif = true;
        this._visibilite = () => { if (!document.hidden) this.planifier(50); };
        this._enLigne = () => this.planifier(50);
        document.addEventListener("visibilitychange", this._visibilite);
        window.addEventListener("online", this._enLigne);
        this.planifier(0);
    }

    arreter() {
        this.actif = false;
        clearTimeout(this.minuterie);
        document.removeEventListener("visibilitychange", this._visibilite);
        window.removeEventListener("online", this._enLigne);
    }

    planifier(delai) {
        if (!this.actif) return;
        clearTimeout(this.minuterie);
        this.minuterie = setTimeout(() => this.cycle(), delai);
    }

    _etat(code, message = "") {
        this.etat = { ...this.etat, code, message };
        this.dispatchEvent(new CustomEvent("etat", { detail: this.etat }));
    }

    async cycle() {
        if (this.enCours) { this.relancer = true; return; }
        this.enCours = true;
        let prochain = document.hidden ? 30000 : 4000;
        try {
            if (!navigator.onLine) throw new HorsLigne();
            if (!this.p.cree_serveur) await this._envoyerCreation();
            if (this.p.identite_a_envoyer) await this._envoyerIdentite();
            const ops = (await idb.parPoste("outbox", this.id)).sort((a, b) => a.seq - b.seq).slice(0, 150);
            if (ops.length) this._etat("envoi");
            const rep = await appel("POST", `/api/postes/${this.id}/sync`, { depuis: this.p.rev || 0, ops: ops.map((o) => o.op) });
            const refus = [];
            for (const r of rep.resultats || []) {
                await idb.effacer("outbox", r.op_id);
                if (!r.ok) refus.push(r);
            }
            await this._integrer(rep);
            for (const r of refus) {
                if (r.raison === "verrouillee") continue;
                this.dispatchEvent(new CustomEvent("refus", { detail: r }));
            }
            await this._envoyerPhotos();
            const attente = await this.enAttente();
            this.etat.attente = attente;
            this._etat(attente ? "envoi" : "ok");
            if (attente && ops.length === 150) prochain = 100;
        } catch (e) {
            const attente = await this.enAttente().catch(() => 0);
            this.etat.attente = attente;
            if (e instanceof HorsLigne) { this._etat("horsligne"); prochain = 8000; }
            else if (e instanceof ErreurApi && e.statut === 401) { this._etat("session", e.message); prochain = 60000; }
            else if (e instanceof ErreurApi && e.raison === "identite") { this._etat("identite", e.message); prochain = 60000; }
            else { this._etat("erreur", e.message || "Erreur"); prochain = 15000; }
        } finally {
            this.enCours = false;
            if (this.relancer) { this.relancer = false; prochain = 50; }
            this.planifier(prochain);
        }
    }

    async _envoyerCreation() {
        const c = this.p.creation;
        const rep = await appel("POST", "/api/postes", { id: this.id, champs: c.champs, ope_poste_id: c.ope_poste_id ?? null });
        this.p.cree_serveur = true;
        this.p.code = rep.poste.code;
        this.p.statut = rep.poste.statut;
        this.p.rev = 0;
        delete this.p.creation;
        await idb.ecrire("postes", this.p);
        this._notifier({ poste: true });
    }

    async _envoyerIdentite() {
        await appel("POST", `/api/postes/${this.id}/identite`, this.p.moi);
        this.p.identite_a_envoyer = false;
        await idb.ecrire("postes", this.p);
    }

    async _integrer(rep) {
        // Saisies locales pas encore confirmees : elles restent visibles par
        // dessus la version du serveur.
        const attente = {};
        for (const o of (await idb.parPoste("outbox", this.id)).sort((a, b) => a.seq - b.seq)) {
            if (o.op.action === "maj" || o.op.action === "creer") {
                attente[o.op.id] = fusion(attente[o.op.id], o.op.champs);
            }
        }
        const changes = { elements: [], photos: [], poste: false };
        if (rep.poste) {
            const srv = rep.poste;
            this.p.base = srv.donnees;
            this.p.donnees = fusion(srv.donnees, attente[this.id]);
            Object.assign(this.p, { code: srv.code, statut: srv.statut, origine: srv.origine,
                                    valide_le: srv.valide_le, ope_poste_id: srv.ope_poste_id });
            changes.poste = true;
        }
        if (rep.statut && rep.statut !== this.p.statut) { this.p.statut = rep.statut; changes.poste = true; }
        const maj = [];
        for (const el of rep.elements || []) {
            const local = this.elements.get(el.id);
            const rec = { ...el, poste_id: this.id, base: el.donnees, serveur: true,
                          donnees: fusion(el.donnees, attente[el.id]) };
            if (local && local.supprime && !el.supprime && attente[el.id] === undefined) rec.supprime = local.supprime;
            this.elements.set(el.id, rec);
            maj.push(rec);
            changes.elements.push(el.id);
        }
        await idb.ecrireTous("elements", maj);
        const majPh = [];
        for (const ph of rep.photos || []) {
            const local = this.photos.get(ph.id);
            const rec = { ...(local || {}), ...ph, poste_id: this.id, envoyee: true };
            this.photos.set(ph.id, rec);
            majPh.push(rec);
            changes.photos.push(ph.id);
        }
        await idb.ecrireTous("photos", majPh);
        this.p.rev = rep.rev;
        this.p.synchro_le = new Date().toISOString();
        await idb.ecrire("postes", this.p);
        if (changes.poste || changes.elements.length || changes.photos.length) this._notifier(changes);
    }

    async _envoyerPhotos() {
        for (const ph of this.photos.values()) {
            if (ph.envoyee || ph.supprime || !ph.blob) continue;
            const el = this.elements.get(ph.element_id);
            if (!el || !el.serveur) continue;
            const fd = new FormData();
            fd.append("id", ph.id);
            fd.append("element_id", ph.element_id);
            fd.append("fichier", ph.blob, "photo.jpg");
            try {
                await appel("POST", `/api/postes/${this.id}/photos`, fd);
                ph.envoyee = true;
                await idb.ecrire("photos", ph);
            } catch (e) {
                if (e instanceof ErreurApi && e.statut === 415) {
                    ph.supprime = true;
                    await idb.ecrire("photos", ph);
                    this.dispatchEvent(new CustomEvent("refus", { detail: { message: e.message } }));
                } else if (!(e instanceof ErreurApi && e.raison === "attente")) throw e;
            }
        }
    }

    async chargerContexte() {
        const ctx = await appel("GET", `/api/postes/${this.id}/contexte`);
        this.p.contexte = ctx;
        if (ctx.moi && ctx.moi.role && !this.p.identite_a_envoyer) this.p.moi = ctx.moi;
        await idb.ecrire("postes", this.p);
        if (ctx.nb_participants && ctx.nb_participants !== this.participants.length) {
            this.participants = await appel("GET", `/api/postes/${this.id}/participants`);
            await idb.metaEcrire("participants:" + this.id, this.participants);
        }
        this._notifier({ contexte: true });
        return ctx;
    }

    async definirIdentite(role, personne) {
        this.p.moi = { role, personne };
        this.p.identite_a_envoyer = true;
        await idb.ecrire("postes", this.p);
        try {
            if (this.p.cree_serveur && navigator.onLine) await this._envoyerIdentite();
        } catch (e) {
            if (!(e instanceof HorsLigne)) throw e;
        }
        this._notifier({ poste: true });
    }

    // Une fois la main courante validee et tout envoye, le telephone efface
    // ses donnees : elles n'existent plus que sur le serveur.
    async effacerSiTermine() {
        if (this.p.statut !== "validee" || (await this.enAttente())) return false;
        this.arreter();
        await idb.effacerPoste(this.id);
        const d = this.d;
        await idb.ecrire("postes", { id: this.id, statut: "validee", archive: true,
            donnees: { manif_nature: d.manif_nature, date: d.date, manif_lieu: d.manif_lieu },
            valide_le: this.p.valide_le || new Date().toISOString(), moi: this.p.moi });
        return true;
    }
}

// ── Postes connus du telephone ──────────────────────────────────────────

export async function postesLocaux() {
    return (await idb.tous("postes")).sort((a, b) => (b.ouvert_le || "").localeCompare(a.ouvert_le || ""));
}

export async function enregistrerAcces(rep) {
    const existant = await idb.lire("postes", rep.poste.id);
    const rec = existant || { id: rep.poste.id, rev: 0, cree_serveur: true };
    Object.assign(rec, {
        code: rep.poste.code, statut: rep.poste.statut, origine: rep.poste.origine,
        ope_poste_id: rep.poste.ope_poste_id, ouvert_le: new Date().toISOString(),
    });
    if (!existant) { rec.donnees = rep.poste.donnees; rec.base = rep.poste.donnees; }
    if (rep.moi && rep.moi.role && !rec.identite_a_envoyer) rec.moi = rep.moi;
    delete rec.archive;
    await idb.ecrire("postes", rec);
    return rec;
}

export async function creerPosteLocal(champs, opePosteId) {
    const rec = {
        id: uuid(), cree_serveur: false, creation: { champs, ope_poste_id: opePosteId ?? null },
        donnees: { ...champs }, base: {}, rev: 0, statut: "en_cours", code: null,
        ouvert_le: new Date().toISOString(), cree_local_le: maintenantLocal(), moi: {},
    };
    await idb.ecrire("postes", rec);
    return rec;
}

export async function oublierPoste(id) {
    await idb.effacerPoste(id);
    await idb.effacer("postes", id);
}
