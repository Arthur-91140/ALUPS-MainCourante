// Ecrans du poste : en cours, main courante (journal), equipe, poste.

import { bilansDuPoste, champsCreation, choisirBilan } from "./bilans.js";
import { apercuSignature, zoneSignature } from "./signature.js";
import { aujourdhui, champ, combinerHeure, confirmer, dateFr, debounce, dureeDepuis, feuille, h, heureCourte,
         heureDe, icone, maintenantLocal, nomComplet, segments, toast, vibrer, vider } from "./ui.js";

const FONCTIONS = [["chef", "Chef"], ["equipier", "Équipier secouriste"], ["secouriste", "Secouriste"],
                   ["stagiaire", "Stagiaire"], ["lat", "L.A.T."], ["medecin", "Médecin"]];
const EVENEMENTS_DEFAUT = ["Arrivée sur poste", "Installation du poste de secours", "Ouverture du poste au SAMU",
                           "Fermeture du poste au SAMU"];

// Regroupe des saisies rapprochees en une seule modification envoyee
export function patcheur(envoyer, signal, ms = 500) {
    let patch = {};
    const flush = debounce(() => {
        if (!Object.keys(patch).length) return;
        const p = patch;
        patch = {};
        envoyer(p);
    }, ms);
    const f = (c) => { Object.assign(patch, c); flush(); };
    f.vider = () => flush.maintenant();
    if (signal) signal.addEventListener("abort", f.vider);
    return f;
}

// Met a jour les champs d'un formulaire deja affiche (modification venue
// d'un autre telephone) sans toucher a celui en cours de saisie.
export function actualiserChamps(conteneur, donnees) {
    for (const el of conteneur.querySelectorAll("[name]")) {
        if (el === document.activeElement) continue;
        const v = donnees[el.name];
        if (el.type === "checkbox") el.checked = !!v;
        else if (el.value !== (v ?? "")) el.value = v ?? "";
    }
    for (const seg of conteneur.querySelectorAll(".segments[data-champ]")) seg.majValeur(donnees[seg.dataset.champ]);
}

export function champHeure(valeur, onchange, { nom = null } = {}) {
    const input = h("input", { class: "input", type: "time", value: heureDe(valeur), name: nom });
    let courante = valeur;
    input.addEventListener("change", () => { courante = combinerHeure(input.value, courante); onchange(courante); });
    const btn = h("button", { type: "button", class: "btn btn-outline btn-sm", "data-c": "blue", onclick: () => {
        courante = maintenantLocal();
        input.value = heureDe(courante);
        vibrer();
        onchange(courante);
    } }, icone("clock"), " Maintenant");
    const el = h("div", { class: "champ-heure" }, input, btn);
    el.input = input;
    el.definir = (v) => { courante = v; if (document.activeElement !== input) input.value = heureDe(v); };
    return el;
}

export function champsPage1(d, onchange, { obligatoires = true } = {}) {
    const txt = (nom, attrs = {}) => {
        const el = h(attrs.multiligne ? "textarea" : "input", {
            class: attrs.multiligne ? "textarea" : "input", value: d[nom] || "", name: nom,
            type: attrs.type || (attrs.multiligne ? null : "text"), rows: attrs.multiligne ? 3 : null,
            autocapitalize: attrs.autocapitalize || "sentences",
        });
        el.addEventListener("input", () => onchange({ [nom]: el.value }));
        return el;
    };
    const req = { requis: obligatoires };
    const nature = segments([["PAPS", "PAPS"], ["DPS", "DPS"]], d.nature, (v) => onchange({ nature: v }));
    nature.dataset.champ = "nature";
    return h("div", null,
        champ("Nature de la manifestation", txt("manif_nature"), req),
        champ("Lieu de la manifestation", txt("manif_lieu"), req),
        champ("Adresse", txt("adresse", { multiligne: true }), { facultatif: true }),
        h("div", { class: "fgrid toujours" },
            champ("Numéro de poste", txt("numero_poste", { autocapitalize: "characters" })),
            champ("Date", txt("date", { type: "date" }), req)),
        h("div", { class: "fgrid toujours" },
            champ("Début du DPS", txt("h_debut", { type: "time" })),
            champ("Fin du DPS", txt("h_fin", { type: "time" }))),
        h("div", { class: "fgrid toujours" },
            champ("Départ du local", txt("h_depart_local", { type: "time" })),
            champ("Retour au local", txt("h_retour_local", { type: "time" }))),
        champ("Nature du DPS", nature, req));
}

function titreVue(texte, ic, retour) {
    return h("div", { class: "titre-vue" },
        retour ? h("a", { class: "retour", href: retour, "aria-label": "Retour" }, icone("arrow-left")) : null,
        ic ? icone(ic) : null, texte);
}

function fab(poste) {
    if (poste.verrouille) return null;
    return h("button", { type: "button", class: "fab", onclick: () => nouvelleIntervention(poste) },
        icone("plus-lg"), "Intervention");
}

export async function nouvelleIntervention(poste) {
    vibrer();
    const champs = { statut: "en_cours" };
    if (bilansDuPoste(poste).length) {
        const bilan = await choisirBilan(poste);
        if (bilan === undefined) return;
        if (bilan) Object.assign(champs, champsCreation(bilan));
    }
    champs.h_arrivee = maintenantLocal();
    const id = await poste.creer("intervention", champs);
    // Ce qui est rempli a la creation : sans autre saisie, l'intervention
    // ouverte par erreur sera abandonnee
    sessionStorage.setItem("nouvelle:" + id, JSON.stringify(champs));
    location.hash = `#/p/${poste.id}/i/${id}`;
}

function nomVictime(d) {
    return nomComplet(d) || (d.dossard ? `Dossard ${d.dossard}` : "Victime sans identité");
}

export function carteIntervention(poste, inter) {
    const d = inter.donnees;
    const terminee = d.statut === "terminee";
    const motifs = d.fiche_bilan ? ["Fiche bilan"] : (d.motifs || []);
    const nbPhotos = poste.photosDe(inter.id).length;
    const duree = h("span", { class: "carte-inter-duree", dataset: { depuis: d.h_arrivee || "" } },
        terminee ? heureCourte(d.h_arrivee) : dureeDepuis(d.h_arrivee));
    return h("a", { class: "carte-inter" + (terminee ? " terminee" : ""), href: `#/p/${poste.id}/i/${inter.id}` },
        h("div", { class: "carte-inter-tete" },
            h("span", { class: "carte-inter-num" }, inter.numero ? `N°${inter.numero}` : "N°…"),
            h("span", { class: "carte-inter-nom" }, nomVictime(d)),
            duree),
        h("div", { class: "carte-inter-pied" },
            h("span", null, icone("clock"), " ", heureCourte(d.h_arrivee)),
            motifs.length ? h("span", null, motifs.slice(0, 3).join(", "))
                : d.bilan_nom ? h("span", null, d.bilan_nom) : h("span", { class: "muted" }, "Motif à préciser"),
            nbPhotos ? h("span", null, icone("camera"), " ", nbPhotos) : null,
            terminee && d.depart_mode ? h("span", { class: "badge " + (d.depart_mode === "EVAC" ? "badge-rouge" : "badge-vert") }, d.depart_mode) : null,
            inter.cree_par ? h("span", null, icone("person"), " ", inter.cree_par.replace(/ \(.*\)$/, "")) : null));
}

function rafraichirDurees(conteneur) {
    for (const el of conteneur.querySelectorAll(".carte-inter:not(.terminee) .carte-inter-duree")) {
        el.textContent = dureeDepuis(el.dataset.depuis);
        const min = (Date.now() - new Date(el.dataset.depuis).getTime()) / 60000;
        el.classList.toggle("long", min >= 30);
    }
}

// ── En cours (accueil du poste) ─────────────────────────────────────────

export async function vuePosteAccueil({ vue, signal, poste }) {
    const dessiner = () => {
        const d = poste.d;
        const inters = poste.interventions();
        const enCours = inters.filter((i) => i.donnees.statut !== "terminee");
        const terminees = inters.filter((i) => i.donnees.statut === "terminee").reverse();
        const maraudes = poste.evenements().filter((e) => e.donnees.categorie === "maraude" && !e.donnees.h_fin);
        const libelles = poste.contexte.evenements || EVENEMENTS_DEFAUT;
        vider(vue,
            poste.p.validation_locale && poste.p.statut !== "validee" ? h("div", { class: "alert alert-warning" }, icone("hourglass-split"),
                "Main courante validée sur ce téléphone : en attente d'envoi au serveur.") : null,
            poste.p.statut === "validee" ? h("div", { class: "alert alert-success" }, icone("patch-check"),
                "Main courante validée : plus aucune modification possible.") : null,
            d.date > aujourdhui() && !poste.verrouille ? h("div", { class: "alert alert-info preparation" }, icone("calendar-event"),
                h("div", { class: "grandit" },
                    h("div", null, h("b", null, `Main courante préparée pour le ${dateFr(d.date)}.`),
                        " D'ici là, complétez l'équipe, les véhicules et les bilans personnalisés."),
                    h("div", { class: "rangee-btn mt" },
                        h("a", { class: "btn btn-outline btn-sm", "data-c": "blue", href: `#/p/${poste.id}/equipe` }, icone("people"), " Équipe"),
                        h("a", { class: "btn btn-outline btn-sm", "data-c": "blue", href: `#/p/${poste.id}/poste` }, icone("truck"), " Véhicules"),
                        h("a", { class: "btn btn-outline btn-sm", "data-c": "blue", href: `#/p/${poste.id}/bilans` }, icone("ui-checks-grid"), " Bilans")))) : null,
            h("div", { class: "section" },
                h("div", { class: "poste-tete" },
                    h("div", { class: "poste-tete-corps" },
                        h("h1", null, d.manif_nature || "Poste sans nom"),
                        h("p", null, [d.manif_lieu, dateFr(d.date), d.h_debut && `${d.h_debut.replace(":", "h")} – ${(d.h_fin || "").replace(":", "h")}`]
                            .filter(Boolean).join(" · "))),
                    poste.p.code ? h("a", { class: "btn btn-outline btn-sm", "data-c": "blue", href: `#/p/${poste.id}/partage` },
                        icone("qr-code"), " Code") : null),
                // Cesures conditionnelles : les libelles passent sur deux
                // lignes sur les plus petits telephones au lieu de deborder
                h("div", { class: "compteurs" },
                    h("div", { class: "compteur-bloc" }, h("b", null, enCours.length), h("span", null, "En cours")),
                    h("div", { class: "compteur-bloc" }, h("b", null, inters.length), h("span", null, "Inter­ventions")),
                    h("div", { class: "compteur-bloc" }, h("b", null, inters.filter((i) => i.donnees.depart_mode === "EVAC").length),
                        h("span", null, "Évacua­tions")))),
            !poste.verrouille ? h("div", { class: "section" },
                h("div", { class: "fsec" }, icone("stopwatch"), "Noter dans la main courante"),
                h("div", { class: "chips chips-defile" },
                    libelles.map((lib) => h("button", { type: "button", class: "chip evt", onclick: () => horodater(poste, lib) }, lib)),
                    h("button", { type: "button", class: "chip evt", onclick: () => editerEvenement(poste, null, "maraude") },
                        icone("signpost-split"), "Maraude"),
                    h("button", { type: "button", class: "chip evt", onclick: () => editerEvenement(poste, null, "autre") },
                        icone("pencil"), "Autre"))) : null,
            maraudes.length ? h("div", { class: "section" },
                h("div", { class: "fsec" }, icone("signpost-split"), "Maraudes en cours"),
                h("div", { class: "liste" }, maraudes.map((m) => h("div", { class: "ligne" },
                    h("div", { class: "ligne-corps", onclick: () => editerEvenement(poste, m.id) },
                        h("div", { class: "ligne-titre complet" }, (m.donnees.secouristes || []).join(", ") || "Maraude"),
                        h("div", { class: "ligne-sous" }, `Partie à ${heureCourte(m.donnees.h_debut)} · depuis ${dureeDepuis(m.donnees.h_debut)}`)),
                    !poste.verrouille ? h("button", { type: "button", class: "btn btn-green btn-sm", onclick: async () => {
                        await poste.maj("evenement", m.id, { h_fin: maintenantLocal() });
                        toast("Retour de maraude noté.", "success");
                    } }, "Retour") : null)))) : null,
            h("div", { class: "fsec mt" }, icone("activity"), "Interventions en cours",
                enCours.length ? h("span", { class: "compteur" }, enCours.length) : null),
            enCours.length ? h("div", { class: "liste mb", id: "en-cours" }, enCours.map((i) => carteIntervention(poste, i)))
                : h("div", { class: "vide" }, icone("check2-circle"), "Aucune intervention en cours"),
            terminees.length ? h("div", { class: "fsec mt" }, icone("check2-all"), "Terminées",
                h("span", { class: "compteur" }, terminees.length)) : null,
            terminees.length ? h("div", { class: "liste" }, terminees.slice(0, 8).map((i) => carteIntervention(poste, i))) : null,
            terminees.length > 8 ? h("a", { class: "btn btn-ghost btn-bloc mt", href: `#/p/${poste.id}/journal` },
                "Toute la main courante", icone("chevron-right")) : null,
            fab(poste));
    };
    dessiner();
    const redessiner = debounce(() => { if (!signal.aborted) dessiner(); }, 120);
    poste.addEventListener("maj", redessiner, { signal });
    const minuterie = setInterval(() => rafraichirDurees(vue), 20000);
    signal.addEventListener("abort", () => clearInterval(minuterie));
}

// ── Evenements (horodatages, maraudes, autres) ──────────────────────────

async function horodater(poste, libelle) {
    vibrer();
    const id = await poste.creer("evenement", { categorie: "horodatage", libelle, h_debut: maintenantLocal() });
    toast(`« ${libelle} » noté à ${heureCourte(maintenantLocal())}.`, "success",
        { libelle: "Modifier", faire: () => editerEvenement(poste, id) });
}

export function editerEvenement(poste, id, categorie = null) {
    const el = id ? poste.elements.get(id) : null;
    const d = el ? { ...el.donnees } : { categorie, h_debut: maintenantLocal(), secouristes: [] };
    const cat = d.categorie;
    const titres = { horodatage: "Événement", maraude: "Maraude", autre: "Autre événement" };
    const lecture = poste.verrouille;
    feuille(titres[cat] || "Événement", (fermer) => {
        const debut = champHeure(d.h_debut, (v) => { d.h_debut = v; });
        const fin = champHeure(d.h_fin, (v) => { d.h_fin = v; });
        const libelle = h("input", { class: "input", value: d.libelle || "" });
        const texte = h("textarea", { class: "textarea", rows: 4, value: d.texte || "", placeholder: "Contenu libre" });
        const membres = poste.membres().map((m) => nomComplet(m.donnees));
        const choixSecouriste = (i) => {
            const s = h("select", { class: "select" }, h("option", { value: "" }, "— Choisir —"),
                [...new Set([...membres, ...(d.secouristes || [])])].map((n) => h("option", { value: n, selected: (d.secouristes || [])[i] === n }, n)));
            s.addEventListener("change", () => { const l = [...(d.secouristes || [])]; l[i] = s.value; d.secouristes = l; });
            return s;
        };
        const corps = h("div", null,
            cat === "horodatage" ? champ("Libellé", libelle) : null,
            cat === "autre" ? champ("Libellé", libelle, { facultatif: true }) : null,
            cat === "autre" ? champ("Détail", texte, { facultatif: true }) : null,
            champ(cat === "maraude" ? "Départ" : cat === "horodatage" ? "Heure" : "Début", debut),
            cat !== "horodatage" ? champ(cat === "maraude" ? "Retour" : "Fin", fin, { facultatif: cat !== "maraude" }) : null,
            cat === "maraude" ? h("div", { class: "fgrid" }, champ("Secouriste 1", choixSecouriste(0)), champ("Secouriste 2", choixSecouriste(1))) : null,
            lecture ? null : h("div", { class: "rangee-btn mt" },
                el ? h("button", { type: "button", class: "btn btn-outline", "data-c": "red", onclick: async () => {
                    if (await confirmer("Supprimer cet événement ?", "Il disparaîtra de la main courante (la suppression reste tracée).",
                        { libelle: "Supprimer", danger: true })) { await poste.supprimer("evenement", id); fermer(); }
                } }, icone("trash")) : null,
                h("button", { type: "button", class: "btn btn-primary", onclick: async () => {
                    const champs = { categorie: cat, h_debut: d.h_debut || "", h_fin: d.h_fin || "" };
                    if (cat !== "maraude") champs.libelle = libelle.value.trim();
                    if (cat === "autre") champs.texte = texte.value.trim();
                    if (cat === "maraude") champs.secouristes = (d.secouristes || []).filter(Boolean);
                    if (!champs.h_debut) return toast("Indiquez l'heure.", "warning");
                    if (cat === "horodatage" && !champs.libelle) return toast("Indiquez le libellé.", "warning");
                    if (cat === "maraude" && champs.secouristes.length < 2) return toast("Choisissez les deux secouristes de la maraude.", "warning");
                    if (el) await poste.maj("evenement", id, champs); else await poste.creer("evenement", champs);
                    toast("Enregistré.", "success");
                    fermer();
                } }, icone("check2"), " Enregistrer")));
        if (lecture) corps.querySelectorAll("input, select, textarea, button.btn-outline").forEach((x) => { x.disabled = true; });
        return corps;
    });
}

// ── Main courante (journal chronologique) ───────────────────────────────

export async function vueJournal({ vue, signal, poste }) {
    let filtre = "tout";
    const liste = h("div", { class: "journal" });
    const dessinerListe = () => {
        const entrees = [];
        if (filtre !== "evenements") for (const i of poste.interventions()) {
            const d = i.donnees;
            entrees.push({ t: d.h_arrivee || "", el: h("a", { class: "entree", href: `#/p/${poste.id}/i/${i.id}` },
                h("div", { class: "entree-heure" }, heureCourte(d.h_arrivee)),
                h("div", { class: "entree-corps" },
                    h("div", null, h("span", { class: "carte-inter-num" }, i.numero ? `N°${i.numero}` : "N°…"), " ", h("b", null, nomVictime(d))),
                    h("small", null, [d.fiche_bilan ? "Voir fiche bilan" : (d.motifs || []).join(", ") || d.bilan_nom,
                        d.statut === "terminee" ? `${d.depart_mode || ""} à ${heureCourte(d.h_depart)}` : "en cours"].filter(Boolean).join(" · ")))) });
        }
        if (filtre !== "interventions") for (const e of poste.evenements()) {
            const d = e.donnees;
            const texte = d.categorie === "maraude"
                ? `Maraude (${(d.secouristes || []).join(", ")})${d.h_fin ? ` — retour à ${heureCourte(d.h_fin)}` : " — en cours"}`
                : [d.libelle, d.texte].filter(Boolean).join(" : ") + (d.h_fin ? ` (jusqu'à ${heureCourte(d.h_fin)})` : "");
            entrees.push({ t: d.h_debut || "", el: h("div", { class: "entree", role: "button", tabindex: 0, onclick: () => editerEvenement(poste, e.id) },
                h("div", { class: "entree-heure" }, heureCourte(d.h_debut)),
                h("div", { class: "entree-corps" }, texte, h("br"), h("small", null, e.cree_par || ""))) });
        }
        entrees.sort((a, b) => a.t.localeCompare(b.t));
        vider(liste, entrees.length ? entrees.map((e) => e.el) : h("div", { class: "vide" }, icone("journal"), "Rien de noté pour l'instant"));
    };
    vider(vue, titreVue("Main courante", "journal-text"),
        h("div", { class: "mb" }, segments([["tout", "Tout"], ["interventions", "Interventions"], ["evenements", "Événements"]], filtre,
            (v) => { filtre = v; dessinerListe(); })),
        h("div", { class: "section" }, liste), fab(poste));
    dessinerListe();
    poste.addEventListener("maj", debounce(() => { if (!signal.aborted) dessinerListe(); }, 150), { signal });
}

// ── Equipe et feuille de presence ───────────────────────────────────────

function ajouterMembre(poste) {
    const benevoles = poste.contexte.benevoles || [];
    const presents = new Set(poste.membres().map((m) => nomComplet(m.donnees).toUpperCase()));
    feuille("Ajouter un intervenant", (fermer) => {
        const recherche = h("input", { class: "input", type: "search", placeholder: "Rechercher un bénévole", autocomplete: "off" });
        const liste = h("div", { class: "liste mt" });
        const ajouter = async (b) => {
            const q = (b.qualification || "").toUpperCase();
            await poste.creer("membre", { nom: (b.nom || "").toUpperCase(), prenom: b.prenom || "", qualification: b.qualification || "",
                fonction: b.fonction || (q.includes("PSE2") ? "equipier" : q.includes("PSE1") ? "secouriste" : "stagiaire"),
                equipe: "1", benevole_id: Number.isInteger(b.id) ? b.id : null });
            toast(`${nomComplet(b)} ajouté(e).`, "success");
            fermer();
        };
        const filtrer = () => {
            const q = recherche.value.trim().toLowerCase();
            vider(liste, benevoles.filter((b) => !presents.has(nomComplet(b).toUpperCase()) && (!q || nomComplet(b).toLowerCase().includes(q)))
                .slice(0, 40).map((b) => h("button", { type: "button", class: "ligne", onclick: () => ajouter(b) },
                    icone("person-plus"), h("div", { class: "ligne-corps" }, h("div", { class: "ligne-titre" }, nomComplet(b)),
                        h("div", { class: "ligne-sous" }, b.qualification || "")))));
        };
        recherche.addEventListener("input", filtrer);
        filtrer();
        const nom = h("input", { class: "input", autocapitalize: "characters" });
        const prenom = h("input", { class: "input", autocapitalize: "words" });
        const qualif = h("input", { class: "input", placeholder: "PSE1, PSE2, médecin…" });
        let fonction = "secouriste";
        return h("div", null, benevoles.length ? [recherche, liste] : null,
            h("div", { class: "section mt" }, h("div", { class: "fsec" }, icone("person-plus"), "Personne hors liste (renfort, médecin…)"),
                h("div", { class: "fgrid toujours" }, champ("Nom", nom), champ("Prénom", prenom)),
                champ("Qualification", qualif, { facultatif: true }),
                champ("Fonction", (() => { const s = h("select", { class: "select" }, FONCTIONS.map(([v, l]) => h("option", { value: v, selected: v === fonction }, l)));
                    s.addEventListener("change", () => { fonction = s.value; }); return s; })()),
                h("button", { type: "button", class: "btn btn-primary btn-bloc", onclick: () => {
                    if (nom.value.trim().length < 2) return toast("Indiquez le nom.", "warning");
                    ajouter({ nom: nom.value.trim(), prenom: prenom.value.trim(), qualification: qualif.value.trim(), fonction });
                } }, "Ajouter")));
    });
}

function signerPresence(poste, membre) {
    feuille(`Signature — ${nomComplet(membre.donnees)}`, (fermer) => {
        const zone = zoneSignature();
        return h("div", null,
            h("p", { class: "muted mb" }, "Feuille de présence des intervenants : signez dans le cadre."),
            zone,
            h("button", { type: "button", class: "btn btn-green btn-lg btn-bloc mt", onclick: async () => {
                if (zone.vide()) return toast("Signature vide.", "warning");
                await poste.maj("membre", membre.id, { signature: zone.valeur() });
                toast("Signature enregistrée.", "success");
                fermer();
            } }, icone("check2"), " Valider la signature"));
    });
}

export async function vueEquipe({ vue, signal, poste }) {
    const dessiner = () => {
        const d = poste.d;
        const membres = poste.membres();
        const numerique = d.presence === "numerique";
        const ligne = (m) => {
            const md = m.donnees;
            const fonction = h("select", { class: "select", disabled: poste.verrouille, "aria-label": "Fonction" },
                FONCTIONS.map(([v, l]) => h("option", { value: v, selected: md.fonction === v }, l)));
            fonction.addEventListener("change", () => poste.maj("membre", m.id, { fonction: fonction.value }));
            const equipe = h("select", { class: "select", disabled: poste.verrouille, "aria-label": "Équipe" },
                [["1", "Éq. 1"], ["2", "Éq. 2"]].map(([v, l]) => h("option", { value: v, selected: (md.equipe || "1") === v }, l)));
            equipe.addEventListener("change", () => poste.maj("membre", m.id, { equipe: equipe.value }));
            return h("div", { class: "membre" },
                h("div", { class: "membre-nom" }, nomComplet(md), h("small", null, md.qualification || "")),
                h("div", { class: "membre-reglages" }, fonction, equipe),
                numerique ? (md.signature
                    ? h("button", { type: "button", class: "btn btn-ghost btn-sm btn-sig", title: "Signé", onclick: () => !poste.verrouille && signerPresence(poste, m) },
                        apercuSignature(md.signature))
                    : h("button", { type: "button", class: "btn btn-outline btn-sm", "data-c": "blue", disabled: poste.verrouille,
                        title: "Faire signer la feuille de présence", onclick: () => signerPresence(poste, m) },
                        icone("pen"), h("span", { class: "masque-mobile" }, " Signer"))) : null,
                poste.verrouille ? null : h("button", { type: "button", class: "btn btn-ghost btn-sm", "aria-label": "Retirer", onclick: async () => {
                    if (await confirmer("Retirer de l'équipe ?", nomComplet(md), { libelle: "Retirer", danger: true })) poste.supprimer("membre", m.id);
                } }, icone("x-lg")));
        };
        const chef = h("select", { class: "select", name: "chef_poste", disabled: poste.verrouille },
            h("option", { value: "" }, "— Choisir —"),
            [...new Set([...membres.map((m) => nomComplet(m.donnees)), d.chef_poste].filter(Boolean))]
                .map((n) => h("option", { value: n, selected: n === d.chef_poste }, n)));
        chef.addEventListener("change", () => poste.maj("poste", poste.id, { chef_poste: chef.value }));
        const presence = segments([["papier", "Papier"], ["numerique", "Sur l'écran"]], d.presence,
            (v) => poste.maj("poste", poste.id, { presence: v }));
        const signes = membres.filter((m) => m.donnees.signature).length;
        vider(vue, titreVue("Équipe", "people-fill"),
            h("div", { class: "section" }, champ("Chef de poste", chef),
                champ("Feuille de présence", presence, { aide: numerique ? `${signes} / ${membres.length} signature(s)` : "Feuille papier remplie avec les documents de la sentinelle." })),
            ["1", "2"].map((eq) => {
                const ms = membres.filter((m) => (m.donnees.equipe || "1") === eq);
                return ms.length || eq === "1" ? h("div", { class: "section" },
                    h("div", { class: "fsec" }, icone("people"), `Équipe ${eq} + binôme ${eq}`, h("span", { class: "compteur" }, ms.length)),
                    ms.length ? ms.map(ligne) : h("div", { class: "vide" }, "Personne")) : null;
            }),
            poste.verrouille ? null : h("button", { type: "button", class: "btn btn-outline btn-lg btn-bloc", "data-c": "blue",
                onclick: () => ajouterMembre(poste) }, icone("person-plus"), " Ajouter un intervenant"));
    };
    dessiner();
    // Pas de redessin pendant qu'une liste deroulante est ouverte
    poste.addEventListener("maj", debounce(() => {
        if (!signal.aborted && !(document.activeElement && document.activeElement.tagName === "SELECT" && vue.contains(document.activeElement))) dessiner();
    }, 200), { signal });
}

// ── Poste : donnees de la page 1, vehicules, materiel, synthese ─────────

function synthese(poste) {
    const d = poste.d;
    const inters = poste.interventions();
    const debut = d.h_debut ? d.h_debut.split(":").map(Number) : null;
    const fin = d.h_fin ? d.h_fin.split(":").map(Number) : null;
    let duree = null;
    if (debut && fin) { duree = ((fin[0] * 60 + fin[1]) - (debut[0] * 60 + debut[1]) + 1440) % 1440 || 1440; }
    const fmt = (m) => (m === null ? "" : `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, "0") : ""}`);
    const personnes = poste.membres().length;
    const auto = {
        soins: inters.length,
        evac: inters.filter((i) => i.donnees.depart_mode === "EVAC").length,
        dae: inters.some((i) => (i.donnees.gestes || []).some((g) => g.toUpperCase().includes("DAE"))) ? "oui" : "non",
        duree: fmt(duree), personnes, cumul: duree !== null && personnes ? fmt(duree * personnes) : "",
    };
    const finale = {};
    for (const [k, v] of Object.entries(auto)) {
        const s = d["synth_" + k];
        finale[k] = s === undefined || s === null || s === "" ? { v, force: false } : { v: s, force: true };
    }
    return { finale, auto };
}
export { synthese as calculerSynthese };

const LIBELLES_SYNTHESE = { soins: "Soins", evac: "Évacuations", dae: "DAE utilisé", duree: "Durée de poste",
                            personnes: "Personnes", cumul: "Cumul horaire" };

export function casesSynthese(poste, modifiable) {
    const { finale, auto } = synthese(poste);
    return h("div", { class: "synthese" }, Object.entries(LIBELLES_SYNTHESE).map(([k, lib]) =>
        h("div", { class: "synthese-case" + (finale[k].force ? " force" : "") },
            h("b", null, k === "dae" ? (finale[k].v === "oui" ? "Oui" : "Non") : (finale[k].v === "" ? "—" : finale[k].v)),
            h("span", null, lib),
            modifiable ? h("button", { type: "button", "aria-label": "Corriger " + lib, onclick: () => corrigerSynthese(poste, k, lib, auto[k], finale[k]) }) : null)));
}

function corrigerSynthese(poste, k, lib, auto, actuel) {
    feuille(`Corriger : ${lib}`, (fermer) => {
        const entier = ["soins", "evac", "personnes"].includes(k);
        let input;
        if (k === "dae") input = segments([["oui", "Oui"], ["non", "Non"]], actuel.v, (v) => { input.valeur = v; });
        else input = h("input", { class: "input", value: actuel.v, inputmode: entier ? "numeric" : "text" });
        return h("div", null,
            h("p", { class: "muted mb" }, `Valeur calculée : ${auto === "" ? "—" : auto}`),
            champ(lib, input),
            h("div", { class: "rangee-btn" },
                h("button", { type: "button", class: "btn btn-outline", onclick: async () => {
                    await poste.maj("poste", poste.id, { ["synth_" + k]: null }); fermer();
                } }, "Calcul automatique"),
                h("button", { type: "button", class: "btn btn-primary", onclick: async () => {
                    let v = k === "dae" ? (input.valeur || actuel.v) : input.value.trim();
                    if (entier) { v = parseInt(v, 10); if (Number.isNaN(v) || v < 0) return toast("Nombre attendu.", "warning"); }
                    await poste.maj("poste", poste.id, { ["synth_" + k]: v });
                    fermer();
                } }, "Enregistrer")));
    });
}

export async function vuePoste({ vue, signal, poste }) {
    const d = poste.d;
    const lecture = poste.verrouille;
    const sauver = patcheur((c) => poste.maj("poste", poste.id, c), signal, 600);
    const page1 = champsPage1(d, sauver);
    const zoneSynthese = h("div");
    const dessinerSynthese = () => vider(zoneSynthese, casesSynthese(poste, !lecture));
    dessinerSynthese();

    // Vehicules (2 lignes du formulaire federal)
    const vehicules = [...(d.vehicules || []), {}, {}].slice(0, 2).map((v) => ({ immat: "", role: "", chauffeur: "", ...v }));
    const envoyerVehicules = () => sauver({ vehicules: vehicules.filter((v) => v.immat || v.role || v.chauffeur) });
    const listeImmat = h("datalist", { id: "immats" }, (poste.contexte.vehicules || []).map((v) =>
        h("option", { value: v.immatriculation }, v.nom || "")));
    const membres = poste.membres().map((m) => nomComplet(m.donnees));
    const lignesVehicules = vehicules.map((v, i) => {
        const immat = h("input", { class: "input", value: v.immat, list: "immats", autocapitalize: "characters", placeholder: "Immatriculation" });
        immat.addEventListener("input", () => { v.immat = immat.value.toUpperCase(); envoyerVehicules(); });
        const role = h("input", { class: "input", value: v.role, placeholder: "Rôle (poste, évacuation…)" });
        role.addEventListener("input", () => { v.role = role.value; envoyerVehicules(); });
        const chauffeur = h("select", { class: "select" }, h("option", { value: "" }, "Chauffeur"),
            [...new Set([...membres, v.chauffeur].filter(Boolean))].map((n) => h("option", { value: n, selected: n === v.chauffeur }, n)));
        chauffeur.addEventListener("change", () => { v.chauffeur = chauffeur.value; envoyerVehicules(); });
        return h("div", { class: "mb" }, h("div", { class: "label" }, `Véhicule ${i + 1}`),
            h("div", { class: "fgrid toujours" }, immat, role), h("div", { class: "mt" }, chauffeur));
    });

    const stepper = (nom) => {
        const sortie = h("output", null, d[nom] ?? 0);
        const changer = (delta) => {
            const v = Math.max(0, Math.min(99, (Number(poste.d[nom]) || 0) + delta));
            sortie.textContent = v;
            sauver({ [nom]: v });
        };
        return h("div", { class: "stepper" },
            h("button", { type: "button", "aria-label": "Moins", onclick: () => changer(-1) }, "−"), sortie,
            h("button", { type: "button", "aria-label": "Plus", onclick: () => changer(1) }, "+"));
    };
    const autres = h("input", { class: "input", name: "materiel_autres", value: d.materiel_autres || "" });
    autres.addEventListener("input", () => sauver({ materiel_autres: autres.value }));
    const observations = h("textarea", { class: "textarea", name: "observations", rows: 5, value: d.observations || "",
        placeholder: "Déroulement du poste, incidents, remarques pour l'autorité d'emploi…" });
    observations.addEventListener("input", () => sauver({ observations: observations.value }));

    const zoneBilans = h("div");
    const dessinerBilans = () => {
        const bilans = bilansDuPoste(poste);
        vider(zoneBilans,
            h("p", { class: "aide mb" }, bilans.length
                ? `Proposés à chaque nouvelle intervention : ${bilans.map((b) => b.donnees.nom || "sans nom").join(", ")}.`
                : poste.estChef ? "Composez les formulaires d'intervention de vos équipiers : motifs, gestes, matériel, constantes…"
                    : "Aucun bilan : les interventions utilisent le formulaire standard."),
            bilans.length || (poste.estChef && !lecture) ? h("a", { class: "btn btn-outline btn-bloc", "data-c": "blue", href: `#/p/${poste.id}/bilans` },
                icone("ui-checks-grid"), poste.estChef && !lecture ? " Gérer les bilans" : " Voir les bilans") : null);
    };
    dessinerBilans();
    const formulaire = h("div", null,
        h("div", { class: "section" }, h("div", { class: "fsec" }, icone("file-earmark-text"), "Données du poste"), page1),
        h("div", { class: "section" }, h("div", { class: "fsec" }, icone("ui-checks-grid"), "Bilans personnalisés"), zoneBilans),
        h("div", { class: "section" }, h("div", { class: "fsec" }, icone("truck"), "Véhicules"), listeImmat, lignesVehicules),
        h("div", { class: "section" }, h("div", { class: "fsec" }, icone("box-seam"), "Matériel"),
            h("div", { class: "label" }, "Nombre de lots"),
            h("div", { class: "lots mb" }, ["a", "b", "c"].map((l) => h("div", { class: "lot" },
                h("span", { class: "lot-nom" }, "Lot " + l.toUpperCase()), stepper("lots_" + l)))),
            champ("Autres", autres, { facultatif: true })),
        h("div", { class: "section" }, h("div", { class: "fsec" }, icone("calculator"), "Synthèse"),
            zoneSynthese, lecture ? null : h("p", { class: "aide" }, "Calculée automatiquement. Touchez une case pour la corriger.")),
        h("div", { class: "section" }, h("div", { class: "fsec" }, icone("chat-left-text"), "Observations de fin de poste"), observations));
    if (lecture) formulaire.querySelectorAll("input, textarea, select, button").forEach((x) => { x.disabled = true; });

    vider(vue, titreVue("Poste", "file-earmark-text"), formulaire,
        poste.estChef && !lecture ? h("a", { class: "btn btn-green btn-lg btn-bloc", href: `#/p/${poste.id}/valider` },
            icone("patch-check"), " Valider la main courante") : null,
        !poste.estChef && !lecture ? h("p", { class: "centre muted petit" }, "Seul le chef de poste peut valider la main courante.") : null);

    poste.addEventListener("maj", (e) => {
        if (e.detail.poste) actualiserChamps(formulaire, poste.d);
        dessinerSynthese();
        dessinerBilans();
    }, { signal });
}
