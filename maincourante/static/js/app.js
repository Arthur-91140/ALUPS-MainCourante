// Point d'entree : routage, barre du haut, navigation, accueil, creation,
// acces par code et choix de l'identite.

import { idb } from "./idb.js";
import { ErreurApi, HorsLigne, Poste, RACINE, appel, creerPosteLocal, enregistrerAcces,
         oublierPoste, postesLocaux } from "./sync.js";
import { aujourdhui, champ, confirmer, dateFr, feuille, h, icone, interrupteur, nomComplet,
         segments, toast, vider } from "./ui.js";
import { champsPage1, vueEquipe, vueJournal, vuePoste, vuePosteAccueil } from "./vues.js";
import { vueBilans, vueEditeurBilan } from "./bilans.js";
import { vueIntervention } from "./intervention.js";
import { vueValidation } from "./validation.js";

const vue = document.getElementById("vue");
const titre = document.getElementById("titre");
const nav = document.getElementById("nav");
const pastilleSync = document.getElementById("etat-sync");
const menuBtn = document.getElementById("menu-btn");

let courant = null;          // Poste ouvert
let nettoyage = null;        // AbortController de la vue affichee

const ID = "([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})";
const ROUTES = [
    [/^$/, vueAccueil, false],
    [/^creer$/, vueCreer, false],
    [new RegExp(`^p/${ID}$`), vuePosteAccueil, true],
    [new RegExp(`^p/${ID}/qui$`), vueIdentite, true],
    [new RegExp(`^p/${ID}/i/${ID}$`), vueIntervention, true],
    [new RegExp(`^p/${ID}/journal$`), vueJournal, true],
    [new RegExp(`^p/${ID}/equipe$`), vueEquipe, true],
    [new RegExp(`^p/${ID}/poste$`), vuePoste, true],
    [new RegExp(`^p/${ID}/bilans$`), vueBilans, true],
    [new RegExp(`^p/${ID}/bilans/${ID}$`), vueEditeurBilan, true],
    [new RegExp(`^p/${ID}/valider$`), vueValidation, true],
    [new RegExp(`^p/${ID}/partage$`), vuePartage, true],
];

export function aller(chemin) {
    if (location.hash === "#/" + chemin) router();
    else location.hash = "#/" + chemin;
}

async function router() {
    const brut = location.hash.replace(/^#\/?/, "");
    if (brut.startsWith("rejoindre=")) {
        const code = decodeURIComponent(brut.slice(10));
        history.replaceState(null, "", location.pathname);
        return rejoindre(code);
    }
    if (nettoyage) nettoyage.abort();
    nettoyage = new AbortController();
    const signal = nettoyage.signal;
    document.getElementById("feuilles").replaceChildren();
    window.scrollTo(0, 0);

    for (const [motif, vueFn, dansPoste] of ROUTES) {
        const m = brut.match(motif);
        if (!m) continue;
        if (!dansPoste) {
            fermerPoste();
            afficherCadre(null);
            return vueFn({ vue, signal });
        }
        const poste = await assurerPoste(m[1]);
        if (!poste || signal.aborted) return;
        if (poste.p.archive) return vueArchive(poste);
        if (!poste.moi.role && !brut.endsWith("/qui")) return aller(`p/${poste.id}/qui`);
        afficherCadre(poste, brut);
        try {
            return await vueFn({ vue, signal, poste, params: m.slice(2) });
        } catch (e) {
            console.error(e);
            vider(vue, h("div", { class: "alert alert-danger" }, icone("exclamation-octagon"), e.message));
        }
        return;
    }
    aller("");
}

async function assurerPoste(id) {
    if (courant && courant.id === id) return courant;
    fermerPoste();
    let poste = await Poste.ouvrir(id);
    if (!poste) {
        // Donnees locales effacees mais acces encore valide : on recupere
        try {
            const rep = await appel("GET", "/api/mes-postes");
            const p = rep.postes.find((x) => x.id === id);
            if (p) {
                await enregistrerAcces({ poste: p, moi: p.moi });
                poste = await Poste.ouvrir(id);
            }
        } catch (e) { /* hors ligne ou session perdue */ }
    }
    if (!poste) {
        toast("Ce poste n'est pas connu sur ce téléphone.", "warning");
        aller("");
        return null;
    }
    courant = poste;
    poste.p.ouvert_le = new Date().toISOString();
    idb.ecrire("postes", poste.p);
    if (poste.p.archive) return poste;
    poste.addEventListener("etat", (e) => afficherEtat(e.detail));
    poste.addEventListener("refus", (e) => toast(e.detail.message || "Modification refusée", "error"));
    poste.addEventListener("maj", (e) => {
        if (e.detail.poste) majTitre(poste);
        majPastilles(poste);
        if (poste.p.statut === "validee") poste.effacerSiTermine().then((fait) => { if (fait) router(); });
    });
    poste.demarrer();
    if (poste.p.cree_serveur && navigator.onLine) poste.chargerContexte().catch(() => {});
    return poste;
}

function fermerPoste() {
    if (courant) courant.arreter();
    courant = null;
}

// ── Cadre : titre, etat de synchro, navigation basse, menu ──────────────

function afficherCadre(poste, route = "") {
    const dansPoste = !!poste && !!poste.moi.role;
    document.body.classList.toggle("avec-nav", dansPoste);
    nav.hidden = !dansPoste;
    menuBtn.hidden = !poste;
    if (!poste) {
        titre.replaceChildren();
        pastilleSync.hidden = true;
        pastilleSync.parentElement.classList.remove("etat-alerte");
        return;
    }
    majTitre(poste);
    afficherEtat(poste.etat);
    const onglets = [
        ["", "clipboard2-pulse", "En cours"], ["journal", "journal-text", "Main courante"],
        ["equipe", "people-fill", "Équipe"], ["poste", "file-earmark-text", "Poste"],
    ];
    const actif = route.split("/")[2] || "";
    vider(nav, onglets.map(([r, ic, lib]) => h("a", {
        href: `#/p/${poste.id}${r ? "/" + r : ""}`, class: (actif === r || (r === "" && actif === "i")) ? "active" : "",
    }, icone(ic), h("span", null, lib), r === "" ? h("span", { class: "pastille", hidden: true, id: "pastille-cours" }) : null)));
    majPastilles(poste);
}

function majTitre(poste) {
    const d = poste.d;
    vider(titre, h("span", { class: "nom" }, d.manif_nature || "Poste sans nom"),
        h("small", null, [dateFr(d.date), poste.moi.personne].filter(Boolean).join(" · ")));
}

function majPastilles(poste) {
    const p = document.getElementById("pastille-cours");
    if (!p) return;
    const n = poste.interventions().filter((i) => i.donnees.statut !== "terminee").length;
    p.hidden = !n;
    p.textContent = n;
}

// Rien tant que la synchronisation se fait (envoi compris, pour que le titre
// ne bouge pas a chaque saisie) : la place va au nom du poste. Hors ligne,
// une icone et le nombre de saisies en attente ; le texte quand il faut agir.
function afficherEtat(etat) {
    const libelles = {
        ok: "À jour", envoi: "Envoi…", horsligne: "Hors ligne", session: "Accès expiré",
        identite: "Identité ?", erreur: "Erreur",
    };
    const libelle = libelles[etat.code] || "";
    const attente = etat.attente && etat.code !== "ok" ? etat.attente : 0;
    const aAgir = ["session", "erreur", "identite"].includes(etat.code);
    pastilleSync.hidden = !courant || !(aAgir || etat.code === "horsligne");
    // Pastille avec du texte : sur un petit ecran, le logo laisse sa place
    // au nom du poste
    pastilleSync.parentElement.classList.toggle("etat-alerte", aAgir && !pastilleSync.hidden);
    pastilleSync.title = libelle + (attente ? ` : ${attente} saisie(s) en attente` : "");
    pastilleSync.setAttribute("aria-label", `Synchronisation : ${pastilleSync.title}`);
    if (aAgir) {
        pastilleSync.replaceChildren(libelle + (attente ? ` · ${attente}` : ""));
        pastilleSync.className = "etat-sync erreur";
    } else {
        pastilleSync.replaceChildren(icone("wifi-off"), attente ? h("span", null, attente) : "");
        pastilleSync.className = "etat-sync horsligne compacte";
    }
}

pastilleSync.addEventListener("click", () => {
    if (!courant) return;
    const e = courant.etat;
    const messages = {
        ok: "Tout est enregistré sur le serveur.",
        envoi: "Envoi en cours.",
        horsligne: "Pas de réseau : vos saisies sont gardées sur ce téléphone et partiront dès le retour du réseau.",
        session: "L'accès de ce téléphone a expiré : saisissez à nouveau le code du poste. Rien n'est perdu.",
        identite: "Indiquez qui vous êtes pour envoyer vos saisies.",
        erreur: e.message,
    };
    feuille("Synchronisation", (fermer) => h("div", null,
        h("p", { class: "mb" }, messages[e.code] || ""),
        e.attente ? h("p", { class: "mb muted" }, `${e.attente} modification(s) en attente d'envoi.`) : null,
        courant.p.synchro_le ? h("p", { class: "mb petit muted" },
            "Dernier échange : " + new Date(courant.p.synchro_le).toLocaleTimeString("fr-FR")) : null,
        e.code === "session" ? formulaireCode(courant.p.code || "") : null,
        e.code === "identite" ? h("a", { class: "btn btn-primary btn-bloc", href: `#/p/${courant.id}/qui`, onclick: fermer }, "Qui êtes-vous ?") : null,
        h("button", { type: "button", class: "btn btn-outline btn-bloc mt",
            onclick: () => { courant.planifier(0); fermer(); } }, icone("arrow-repeat"), " Synchroniser maintenant")));
});

menuBtn.addEventListener("click", () => {
    if (!courant) return;
    const p = courant;
    const fond = h("div", { class: "menu-fond" });
    const fermer = () => { fond.remove(); menu.remove(); };
    fond.addEventListener("click", fermer);
    const lien = (href, ic, lib, classe = "") => h("a", { href, class: classe, onclick: fermer }, icone(ic), lib);
    const menu = h("nav", { class: "menu", "aria-label": "Menu" },
        h("div", { class: "menu-tete" }, h("b", null, p.moi.personne || "Identité non choisie"),
            h("small", null, p.moi.role === "chef" ? "Chef de poste" : p.moi.role ? "Équipier" : "")),
        lien(`#/p/${p.id}/qui`, "person-badge", "Changer d'identité"),
        lien(`#/p/${p.id}/partage`, "qr-code", "Code d'accès du poste"),
        lien(`#/p/${p.id}/poste`, "file-earmark-text", "Infos et synthèse"),
        lien(`#/p/${p.id}/bilans`, "ui-checks-grid", "Bilans personnalisés"),
        p.estChef ? lien(`#/p/${p.id}/valider`, "patch-check", "Valider la main courante") : null,
        lien("#/", "house", "Mes postes"),
        h("button", { type: "button", class: "item danger", onclick: async () => {
            fermer();
            const attente = await p.enAttente();
            const ok = await confirmer("Retirer ce poste du téléphone ?",
                attente ? `Attention : ${attente} saisie(s) n'ont pas encore été envoyées et seront perdues.`
                        : "Les données restent sur le serveur ; il faudra le code pour revenir.",
                { libelle: "Retirer", danger: true });
            if (!ok) return;
            try { await appel("POST", `/api/postes/${p.id}/quitter`); } catch (e) { /* hors ligne */ }
            fermerPoste();
            await oublierPoste(p.id);
            aller("");
        } }, icone("box-arrow-right"), "Retirer ce poste du téléphone"));
    document.body.append(fond, menu);
});

// ── Accueil ─────────────────────────────────────────────────────────────

function formulaireCode(valeur = "") {
    const input = h("input", { class: "input input-code", value: valeur, autocomplete: "off", autocapitalize: "characters",
                               spellcheck: "false", maxlength: "9", placeholder: "XXXX-XXXX", "aria-label": "Code du poste" });
    input.addEventListener("input", () => {
        const brut = input.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
        input.value = brut.length > 4 ? `${brut.slice(0, 4)}-${brut.slice(4)}` : brut;
    });
    const bouton = h("button", { type: "submit", class: "btn btn-primary btn-lg btn-bloc mt" }, icone("box-arrow-in-right"), " Rejoindre le poste");
    return h("form", { onsubmit: (e) => { e.preventDefault(); rejoindre(input.value, bouton); } }, input, bouton);
}

async function rejoindre(code, bouton) {
    if (bouton) bouton.disabled = true;
    try {
        const rep = await appel("POST", "/api/rejoindre", { code });
        await enregistrerAcces(rep);
        if (courant && courant.id === rep.poste.id) { courant.planifier(0); toast("Accès rétabli.", "success"); return router(); }
        aller(`p/${rep.poste.id}`);
    } catch (e) {
        toast(e instanceof HorsLigne ? "Pas de réseau : il faut une connexion pour rejoindre un poste." : e.message, "error");
        if (!location.hash) aller("");
    } finally {
        if (bouton) bouton.disabled = false;
    }
}

async function vueAccueil({ vue, signal }) {
    const postes = await postesLocaux();
    const actifs = postes.filter((p) => !p.archive);
    const archives = postes.filter((p) => p.archive);
    const ligne = (p) => h("a", { class: "ligne", href: `#/p/${p.id}` },
        icone(p.archive ? "patch-check-fill" : "clipboard2-pulse"),
        h("div", { class: "ligne-corps" },
            h("div", { class: "ligne-titre" }, (p.donnees && p.donnees.manif_nature) || "Poste sans nom"),
            h("div", { class: "ligne-sous" }, [dateFr(p.donnees && p.donnees.date), p.donnees && p.donnees.manif_lieu,
                p.archive ? "Validée et transmise" : (p.moi && p.moi.role === "chef" ? "Chef de poste" : p.moi && p.moi.role ? "Équipier" : "")]
                .filter(Boolean).join(" · "))),
        icone("chevron-right"));
    vider(vue,
        actifs.length ? h("div", { class: "section" },
            h("div", { class: "fsec" }, icone("phone"), "Mes postes"),
            h("div", { class: "liste" }, actifs.map(ligne))) : null,
        h("div", { class: "card" },
            h("div", { class: "card-head" }, icone("key-fill"), "Rejoindre un poste"),
            h("div", { class: "card-body" },
                h("p", { class: "muted petit mb" }, "Saisissez le code donné par votre chef de poste, ou scannez son QR code avec l'appareil photo."),
                formulaireCode())),
        h("a", { class: "btn btn-outline btn-lg btn-bloc", "data-c": "blue", href: "#/creer" },
            icone("plus-circle"), " Créer une main courante"),
        archives.length ? h("div", { class: "section mt" },
            h("div", { class: "fsec" }, icone("archive"), "Validées sur ce téléphone"),
            h("div", { class: "liste" }, archives.map(ligne))) : null,
        h("p", { class: "centre petit muted mt" }, "ALUPS — Main courante numérique"));
}

function vueArchive(poste) {
    afficherCadre(null);
    vider(vue, h("div", { class: "section verrou" },
        icone("patch-check-fill"),
        h("h2", { class: "mt" }, "Main courante validée"),
        h("p", { class: "muted mt" }, `${poste.d.manif_nature || ""} — ${dateFr(poste.d.date)}`),
        h("p", { class: "muted mt" }, "Elle a été transmise à l'administration. Les données ont été effacées de ce téléphone."),
        h("div", { class: "rangee-btn mt" },
            h("a", { class: "btn btn-outline", href: "#/" }, "Mes postes"),
            h("button", { type: "button", class: "btn btn-outline", "data-c": "red", onclick: async () => {
                await oublierPoste(poste.id); fermerPoste(); aller("");
            } }, "Retirer de la liste"))));
}

// ── Creation d'une main courante ────────────────────────────────────────

async function vueCreer({ vue, signal }) {
    const d = { date: aujourdhui() };
    let opeId = null;
    const zoneOpe = h("div");
    const formulaire = h("div");
    const dessiner = () => vider(formulaire, champsPage1(d, (c) => Object.assign(d, c)),
        champ("Feuille de présence", segments([["papier", "Papier (sentinelle)"], ["numerique", "Signature sur l'écran"]],
            d.presence, (v) => { d.presence = v; }), { requis: true,
            aide: "Avec la signature sur l'écran, chaque intervenant signe sur le téléphone du chef de poste." }));
    dessiner();
    const bouton = h("button", { type: "submit", class: "btn btn-primary btn-lg btn-bloc" }, icone("check2-circle"), " Créer la main courante");
    vider(vue,
        h("div", { class: "titre-vue" }, h("a", { class: "retour", href: "#/", "aria-label": "Retour" }, icone("arrow-left")),
            "Nouvelle main courante"),
        zoneOpe,
        h("form", { class: "section", onsubmit: async (e) => {
            e.preventDefault();
            const manque = [["manif_nature", "la nature de la manifestation"], ["manif_lieu", "le lieu"], ["date", "la date"],
                ["nature", "la nature du DPS"], ["presence", "le type de feuille de présence"]].filter(([k]) => !d[k]);
            if (manque.length) return toast("Indiquez " + manque.map((m) => m[1]).join(", ") + ".", "warning");
            const limite = new Date(Date.now() + 60 * 864e5);
            const max = `${limite.getFullYear()}-${String(limite.getMonth() + 1).padStart(2, "0")}-${String(limite.getDate()).padStart(2, "0")}`;
            if (d.date > max) return toast("Une main courante se prépare au plus 2 mois à l'avance.", "warning");
            bouton.disabled = true;
            const champs = Object.fromEntries(Object.entries(d).filter(([, v]) => v !== "" && v !== undefined));
            try {
                const rec = await creerPosteLocal(champs, opeId);
                try {
                    const rep = await appel("POST", "/api/postes", { id: rec.id, champs, ope_poste_id: opeId });
                    rec.cree_serveur = true;
                    rec.code = rep.poste.code;
                    rec.donnees = rep.poste.donnees;
                    rec.base = rep.poste.donnees;
                    delete rec.creation;
                    await idb.ecrire("postes", rec);
                } catch (err) {
                    if (err instanceof HorsLigne) toast("Pas de réseau : la main courante est créée sur ce téléphone et sera envoyée dès que possible.", "warning");
                    else { await oublierPoste(rec.id); throw err; }
                }
                aller(`p/${rec.id}/qui`);
            } catch (err) {
                toast(err.message, "error");
                bouton.disabled = false;
            }
        } }, h("div", { class: "fsec" }, icone("file-earmark-text"), "Données du poste"),
            h("p", { class: "aide mb" }, "Vous pouvez la préparer jusqu'à 2 mois à l'avance : équipe, véhicules et bilans personnalisés."),
            formulaire, bouton));

    // Postes prevus dans ALUPS-OPE aujourd'hui : un toucher preremplit
    try {
        const postes = await appel("GET", "/api/postes-ope");
        if (signal.aborted || !postes.length) return;
        vider(zoneOpe, h("div", { class: "section" },
            h("div", { class: "fsec" }, icone("calendar-check"), "Postes prévus (ALUPS-OPE)"),
            h("div", { class: "liste" }, postes.map((p) => h("button", { type: "button", class: "ligne", onclick: () => {
                opeId = p.id;
                const { id, ...champs } = p;
                Object.assign(d, champs);
                dessiner();
                toast("Poste prérempli depuis ALUPS-OPE.", "success");
            } }, icone("calendar-event"), h("div", { class: "ligne-corps" },
                h("div", { class: "ligne-titre" }, p.manif_nature),
                h("div", { class: "ligne-sous" }, [dateFr(p.date), p.manif_lieu, p.h_debut && `${p.h_debut}–${p.h_fin}`].filter(Boolean).join(" · "))),
                icone("chevron-right"))))));
    } catch (e) { /* hors ligne : saisie manuelle */ }
}

// ── Qui etes-vous ? ─────────────────────────────────────────────────────

async function vueIdentite({ vue, signal, poste }) {
    afficherCadre(poste);
    let role = poste.moi.role || "";
    if (poste.p.cree_serveur && navigator.onLine && !poste.contexte.benevoles) {
        try { await poste.chargerContexte(); } catch (e) { /* hors ligne */ }
    }
    const zone = h("div");
    const etapeRole = () => vider(zone,
        h("p", { class: "muted mb" }, "Vous êtes :"),
        h("div", { class: "liste" },
            h("button", { type: "button", class: "ligne", onclick: () => { role = "chef"; etapeNom(); } },
                icone("star-fill"), h("div", { class: "ligne-corps" }, h("div", { class: "ligne-titre" }, "Chef de poste"),
                    h("div", { class: "ligne-sous" }, "Je dirige le poste et valide la main courante")), icone("chevron-right")),
            h("button", { type: "button", class: "ligne", onclick: () => { role = "equipier"; etapeNom(); } },
                icone("person-fill"), h("div", { class: "ligne-corps" }, h("div", { class: "ligne-titre" }, "Équipier"),
                    h("div", { class: "ligne-sous" }, "Je saisis les interventions")), icone("chevron-right"))));

    const etapeNom = () => {
        const benevoles = poste.contexte.benevoles || [];
        const membres = poste.membres().map((m) => m.donnees);
        const connus = new Map();
        for (const b of [...membres, ...benevoles]) connus.set(nomComplet(b).toUpperCase(), b);
        const tous = [...connus.values()].sort((a, b) => (a.nom || "").localeCompare(b.nom || "") || (a.prenom || "").localeCompare(b.prenom || ""));
        const recherche = h("input", { class: "input", type: "search", placeholder: "Rechercher votre nom", autocomplete: "off" });
        const liste = h("div", { class: "liste" });
        const filtrer = () => {
            const q = recherche.value.trim().toLowerCase();
            vider(liste, tous.filter((b) => !q || nomComplet(b).toLowerCase().includes(q)).slice(0, 60).map((b) =>
                h("button", { type: "button", class: "ligne", onclick: () => terminer(b) },
                    icone("person"), h("div", { class: "ligne-corps" }, h("div", { class: "ligne-titre" }, nomComplet(b)),
                        b.qualification ? h("div", { class: "ligne-sous" }, b.qualification) : null))));
            if (!tous.length) liste.append(h("p", { class: "muted petit" }, navigator.onLine
                ? "Aucune liste de bénévoles disponible : saisissez votre nom ci-dessous."
                : "Hors ligne : saisissez votre nom ci-dessous."));
        };
        recherche.addEventListener("input", filtrer);
        filtrer();
        const nom = h("input", { class: "input", autocapitalize: "characters", placeholder: "NOM" });
        const prenom = h("input", { class: "input", autocapitalize: "words", placeholder: "Prénom" });
        vider(zone,
            h("button", { type: "button", class: "btn btn-ghost btn-sm mb", onclick: etapeRole }, icone("arrow-left"),
                role === "chef" ? " Chef de poste" : " Équipier"),
            recherche, h("div", { class: "mt" }, liste),
            h("div", { class: "section mt" }, h("div", { class: "fsec" }, icone("person-plus"), "Je ne suis pas dans la liste"),
                h("div", { class: "fgrid toujours" }, champ("Nom", nom), champ("Prénom", prenom)),
                h("button", { type: "button", class: "btn btn-outline btn-bloc", "data-c": "blue", onclick: () => {
                    if (nom.value.trim().length < 2) return toast("Indiquez votre nom.", "warning");
                    terminer({ nom: nom.value.trim().toUpperCase(), prenom: prenom.value.trim() });
                } }, "Continuer")));
    };

    const terminer = async (b) => {
        const personne = nomComplet(b);
        if (role === "chef" && !poste.d.presence) {
            return feuille("Feuille de présence", (fermer) => h("div", null,
                h("p", { class: "mb muted" }, "Comment les intervenants signent-ils la feuille de présence ?"),
                h("div", { class: "liste" },
                    h("button", { type: "button", class: "ligne", onclick: async () => { fermer(); await poste.maj("poste", poste.id, { presence: "papier" }); terminer(b); } },
                        icone("file-earmark"), h("div", { class: "ligne-corps" }, h("div", { class: "ligne-titre" }, "Papier (sentinelle)"))),
                    h("button", { type: "button", class: "ligne", onclick: async () => { fermer(); await poste.maj("poste", poste.id, { presence: "numerique" }); terminer(b); } },
                        icone("pen"), h("div", { class: "ligne-corps" }, h("div", { class: "ligne-titre" }, "Signature sur l'écran du chef"))))));
        }
        try {
            await poste.definirIdentite(role, personne);
        } catch (e) {
            return toast(e.message, "error");
        }
        // La personne qui rejoint figure dans l'equipe (feuille de presence)
        const dejaMembre = poste.membres().some((m) => nomComplet(m.donnees).toUpperCase() === personne.toUpperCase());
        if (!dejaMembre && !poste.verrouille) {
            const q = (b.qualification || "").toUpperCase();
            await poste.creer("membre", {
                nom: (b.nom || "").toUpperCase(), prenom: b.prenom || "", qualification: b.qualification || "",
                fonction: role === "chef" ? "chef" : q.includes("PSE2") ? "equipier" : "secouriste", equipe: "1",
                benevole_id: Number.isInteger(b.id) ? b.id : null,
            });
        }
        if (role === "chef" && !poste.d.chef_poste) await poste.maj("poste", poste.id, { chef_poste: personne });
        toast(`Bienvenue ${b.prenom || personne}.`, "success");
        aller(`p/${poste.id}`);
    };

    vider(vue, h("div", { class: "titre-vue" }, icone("person-badge"), "Qui êtes-vous ?"),
        h("div", { class: "section" }, zone));
    if (role && poste.moi.personne) etapeNom(); else etapeRole();
}

// ── Partage du code ─────────────────────────────────────────────────────

async function vuePartage({ vue, poste }) {
    const code = poste.p.code;
    const lien = code ? `${location.origin}${RACINE}/#rejoindre=${code}` : "";
    vider(vue,
        h("div", { class: "titre-vue" }, h("a", { class: "retour", href: `#/p/${poste.id}`, "aria-label": "Retour" }, icone("arrow-left")),
            "Code d'accès du poste"),
        h("div", { class: "section centre" },
            code ? [
                h("p", { class: "muted" }, "Les équipiers scannent ce QR code avec l'appareil photo, ou saisissent le code :"),
                h("div", { class: "qr" }, h("img", { src: `${RACINE}/api/postes/${poste.id}/qr.svg`, alt: "QR code d'accès", width: 260, height: 260 })),
                h("div", { class: "code-poste" }, code),
                navigator.share ? h("button", { type: "button", class: "btn btn-outline", "data-c": "blue", onclick: () =>
                    navigator.share({ title: "Main courante", text: `Code du poste : ${code}`, url: lien }).catch(() => {}) },
                    icone("share"), " Partager le lien") : null,
                h("p", { class: "petit muted mt" }, "Ne diffusez ce code qu'à l'équipe : il donne accès aux données des victimes."),
            ] : h("div", { class: "alert alert-warning" }, icone("wifi-off"),
                "Le code sera attribué dès que la main courante aura été envoyée au serveur (réseau nécessaire).")));
}

// ── Demarrage ───────────────────────────────────────────────────────────

window.addEventListener("hashchange", router);
// En developpement, pas de cache hors ligne (fichiers modifies en continu)
if ("serviceWorker" in navigator && !document.querySelector('meta[name="mc-debug"]')) {
    navigator.serviceWorker.register(`${RACINE}/sw.js`, { scope: `${RACINE}/` }).catch(() => {});
}
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
router();
