// Bilans personnalises : le chef de poste compose les formulaires
// d'intervention de ses equipiers avec des blocs (listes de boutons,
// nombres, textes, oui/non, heures). A chaque intervention, on choisit un
// bilan ou l'intervention vierge. Les valeurs sont copiees dans
// l'intervention avec leur libelle : l'impression ne depend plus du bilan.

import { ErreurApi, HorsLigne, appel } from "./sync.js";
import { champ, choixMultiples, choixQuantites, choixUnique, confirmer, debounce, feuille, h, icone,
         interrupteur, maintenantLocal, segments, toast, vibrer, vider } from "./ui.js";
import { patcheur } from "./vues.js";

const TYPES = {
    titre: { icone: "type-h2", libelle: "Titre de section", aide: "Découpe le bilan en parties : « Constantes », « Soins »…" },
    choix: { icone: "ui-checks", libelle: "Liste de boutons", aide: "Motifs, gestes, matériel, signes… avec ou sans quantités" },
    nombre: { icone: "123", libelle: "Nombre", aide: "Température, glycémie, douleur sur 10…" },
    texte: { icone: "input-cursor-text", libelle: "Texte", aide: "Saisie libre, courte ou sur plusieurs lignes" },
    ouinon: { icone: "toggle-on", libelle: "Oui / Non", aide: "Une question fermée" },
    heure: { icone: "clock", libelle: "Heure", aide: "Avec un bouton « Maintenant »" },
};
const ROLES = [["", "Liste libre"], ["motifs", "Motifs de prise en charge"], ["gestes", "Gestes effectués"]];
const MATERIEL_DEFAUT = ["Compresses", "Pansement", "Bande", "Poche de froid", "Couverture de survie", "Sucre"];
const RE_NOMBRE = /^-?\d{1,6}([.,]\d{1,3})?$/;
const OPTIONS_MAX = 40;

const vide = (v) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
const champsDe = (blocs) => (blocs || []).filter((b) => b.type !== "titre");
const versHeure = (v) => {
    const m = /^(\d{1,2})h(\d{2})$/.exec(v || "");
    return m ? `${m[1].padStart(2, "0")}:${m[2]}` : "";
};
const depuisHeure = (hhmm) => (hhmm ? `${Number(hhmm.slice(0, 2))}h${hhmm.slice(3, 5)}` : "");

function nouvelId(blocs) {
    const pris = new Set(blocs.map((b) => b.id));
    let id;
    do { id = Math.random().toString(36).slice(2, 10); } while (!id || pris.has(id));
    return id;
}

export function bilansDuPoste(poste) {
    return poste.liste("bilan").sort((a, b) => (a.donnees.ordre ?? 0) - (b.donnees.ordre ?? 0)
        || (a.donnees.nom || "").localeCompare(b.donnees.nom || ""));
}

function resume(blocs) {
    const noms = champsDe(blocs).map((b) => b.libelle);
    if (!noms.length) return "Aucun champ";
    return noms.slice(0, 5).join(" · ") + (noms.length > 5 ? ` · +${noms.length - 5}` : "");
}

// ── Intervention : choix, valeurs par defaut, formulaire ────────────────

// Resout le bilan choisi, null pour l'intervention vierge, undefined si on
// ferme sans choisir. `actuel` : id du bilan en cours ("" = vierge).
export function choisirBilan(poste, { actuel } = {}) {
    return new Promise((resoudre) => {
        let choix;
        feuille("Quel bilan ?", (fermer) => {
            const prendre = (c) => { choix = c; vibrer(); fermer(); };
            const ligne = (ic, titre, sous, estActuel, faire, classe = "") => h("button", { type: "button", class: "ligne " + classe, onclick: faire },
                icone(ic), h("div", { class: "ligne-corps" }, h("div", { class: "ligne-titre" }, titre), h("div", { class: "ligne-sous" }, sous)),
                estActuel ? h("span", { class: "badge badge-bleu" }, "Actuel") : icone("chevron-right"));
            return h("div", { class: "liste" },
                bilansDuPoste(poste).map((b) => ligne("clipboard2-check", b.donnees.nom || "Bilan sans nom", resume(b.donnees.blocs),
                    actuel === b.id, () => prendre(b))),
                ligne("file-earmark", "Intervention vierge", "Formulaire standard, sans bilan du chef", actuel === "",
                    () => prendre(null), "ligne-vierge"));
        }, { onfermer: () => resoudre(choix) });
    });
}

// Champs d'une nouvelle intervention faite avec ce bilan (valeurs par defaut)
export function champsCreation(bilan) {
    const d = bilan.donnees;
    const champs = { bilan_id: bilan.id, bilan_nom: d.nom || "", valeurs: [] };
    for (const b of champsDe(d.blocs)) {
        if (vide(b.defaut)) continue;
        if (b.role) { champs[b.role] = [...b.defaut]; continue; }
        const v = b.quantites ? b.defaut.map((o) => [o, 1]) : Array.isArray(b.defaut) ? [...b.defaut] : b.defaut;
        champs.valeurs.push({ b: b.id, l: b.libelle, u: b.unite || "", v });
    }
    return champs;
}

export function manquantsBilan(bilan, d) {
    const vals = new Map((d.valeurs || []).map((v) => [v.b, v.v]));
    return champsDe(bilan.donnees.blocs).filter((b) => b.recueillir && vide(b.role ? d[b.role] : vals.get(b.id)))
        .map((b) => b.libelle);
}

// Formulaire d'un bilan. `lire()` rend les donnees de l'intervention,
// `modifier(champs)` les enregistre. Les motifs et les gestes vont dans les
// champs standard, le reste dans `valeurs`.
export function formulaireBilan(bilan, lire, modifier, { lecture = false } = {}) {
    const blocs = bilan.donnees.blocs || [];
    const vals = new Map();
    const charger = () => { vals.clear(); for (const v of lire().valeurs || []) vals.set(v.b, v.v); };
    charger();
    const envoyer = () => {
        const connus = new Set();
        const valeurs = [];
        for (const b of champsDe(blocs)) {
            if (b.role) continue;
            connus.add(b.id);
            const v = vals.get(b.id);
            if (!vide(v)) valeurs.push({ b: b.id, l: b.libelle, u: b.unite || "", v });
        }
        // Valeur d'un bloc retire du bilan depuis la saisie : conservee
        for (const v of lire().valeurs || []) if (!connus.has(v.b)) valeurs.push(v);
        modifier({ valeurs });
    };
    const poser = (b, v) => { vals.set(b.id, v); envoyer(); };
    const rafraichir = [];
    const corps = h("div", { class: "bilan-form" });
    for (const b of blocs) {
        if (b.type === "titre") { corps.append(h("div", { class: "bilan-titre" }, b.libelle)); continue; }
        let entree;
        if (b.type === "choix" && b.role) {
            entree = choixMultiples(b.options, lire()[b.role], (v) => modifier({ [b.role]: v }), b.role === "gestes" ? "geste" : "");
            rafraichir.push(() => entree.majValeur(lire()[b.role]));
        } else if (b.type === "choix" && b.quantites) {
            entree = choixQuantites(b.options, vals.get(b.id), (v) => poser(b, v));
            rafraichir.push(() => entree.majValeur(vals.get(b.id)));
        } else if (b.type === "choix" && b.multiple) {
            entree = choixMultiples(b.options, vals.get(b.id), (v) => poser(b, v));
            rafraichir.push(() => entree.majValeur(vals.get(b.id)));
        } else if (b.type === "choix" || b.type === "ouinon") {
            const opts = b.type === "ouinon" ? ["Oui", "Non"] : b.options;
            entree = choixUnique(opts.map((o) => [o, o]), vals.get(b.id) || "", (v) => poser(b, v));
            rafraichir.push(() => entree.majValeur(vals.get(b.id) || ""));
        } else if (b.type === "nombre") {
            const input = h("input", { class: "input", inputmode: "decimal", value: vals.get(b.id) || "", autocomplete: "off" });
            input.addEventListener("input", () => {
                const v = input.value.trim();
                const ok = v === "" || RE_NOMBRE.test(v);
                input.classList.toggle("erreur", !ok);
                if (ok) poser(b, v);
            });
            entree = b.unite ? h("div", { class: "avec-unite" }, input, h("span", null, b.unite)) : input;
            rafraichir.push(() => { if (document.activeElement !== input) input.value = vals.get(b.id) || ""; });
        } else if (b.type === "texte") {
            const input = h(b.long ? "textarea" : "input", { class: b.long ? "textarea" : "input", rows: b.long ? 3 : null,
                value: vals.get(b.id) || "", maxlength: 1000, autocomplete: "off", autocapitalize: "sentences" });
            input.addEventListener("input", () => poser(b, input.value));
            entree = input;
            rafraichir.push(() => { if (document.activeElement !== input) input.value = vals.get(b.id) || ""; });
        } else if (b.type === "heure") {
            const input = h("input", { class: "input", type: "time", value: versHeure(vals.get(b.id)) });
            input.addEventListener("change", () => poser(b, depuisHeure(input.value)));
            const maintenant = h("button", { type: "button", class: "btn btn-outline btn-sm", "data-c": "blue", onclick: () => {
                input.value = maintenantLocal().slice(11, 16);
                vibrer();
                poser(b, depuisHeure(input.value));
            } }, icone("clock"), " Maintenant");
            entree = h("div", { class: "champ-heure" }, input, maintenant);
            rafraichir.push(() => { if (document.activeElement !== input) input.value = versHeure(vals.get(b.id)); });
        }
        corps.append(h("div", { class: "field" },
            h("div", { class: "label" }, b.libelle, b.recueillir ? h("span", { class: "recueillir" }, " · à recueillir") : null),
            entree, b.aide ? h("div", { class: "aide" }, b.aide) : null));
    }
    if (lecture) corps.querySelectorAll("input, textarea, button").forEach((x) => { x.disabled = true; });
    corps.maj = () => { charger(); rafraichir.forEach((f) => f()); };
    corps.manquants = () => manquantsBilan(bilan, lire());
    return corps;
}

export function apercuBilan(bilan) {
    const d = champsCreation(bilan);
    feuille(`Aperçu : ${bilan.donnees.nom || "bilan"}`, () => h("div", null,
        h("div", { class: "alert alert-info" }, icone("eye"), "Ce que verront les équipiers. Rien n'est enregistré."),
        h("p", { class: "petit muted mb" }, "L'identité (avec la recherche par dossard), l'heure d'arrivée, les photos et le départ restent ceux de l'intervention standard."),
        formulaireBilan(bilan, () => d, (c) => Object.assign(d, c)),
        champ("Détail", h("textarea", { class: "textarea", rows: 2, placeholder: "Précisions…" }), { facultatif: true })));
}

// ── Liste des bilans du poste ───────────────────────────────────────────

function blocsStandard(poste) {
    const ctx = poste.contexte;
    const options = (l) => [...new Set((l || []).map((o) => o.slice(0, 60)))].slice(0, OPTIONS_MAX);
    const liste = (id, libelle, opts, extra = {}) => ({ id, type: "choix", libelle, aide: "", recueillir: false, role: "",
        multiple: true, quantites: false, options: opts, defaut: [], ...extra });
    return [
        liste("motifs", "Motif de prise en charge", options(ctx.motifs), { role: "motifs" }),
        liste("gestes", "Gestes effectués", options(ctx.gestes), { role: "gestes" }),
        liste("materiel", "Matériel utilisé", MATERIEL_DEFAUT, { quantites: true }),
    ].filter((b) => b.options.length);
}

function nouveauBilan(poste) {
    feuille("Nouveau bilan", (fermer) => {
        const nom = h("input", { class: "input", maxlength: 60, placeholder: "Ex. : Malaise chaleur, Ampoule…" });
        const creer = async (blocs) => {
            if (!nom.value.trim()) { nom.focus(); return toast("Donnez un nom au bilan.", "warning"); }
            const id = await poste.creer("bilan", { nom: nom.value.trim(), ordre: bilansDuPoste(poste).length, blocs });
            fermer();
            location.hash = `#/p/${poste.id}/bilans/${id}`;
        };
        const option = (ic, titre, sous, faire) => h("button", { type: "button", class: "ligne", onclick: faire }, icone(ic),
            h("div", { class: "ligne-corps" }, h("div", { class: "ligne-titre" }, titre), h("div", { class: "ligne-sous" }, sous)),
            icone("chevron-right"));
        return h("div", null, champ("Nom du bilan", nom),
            h("div", { class: "liste" },
                option("clipboard2-check", "Partir du formulaire standard", "Motifs, gestes et matériel utilisé, à adapter",
                    () => creer(blocsStandard(poste))),
                option("file-earmark", "Partir de zéro", "Un bilan vide à composer", () => creer([])),
                option("collection", "Depuis la bibliothèque", "Copier le bilan d'un autre chef de poste",
                    () => { fermer(); bibliotheque(poste); })));
    });
}

async function bibliotheque(poste) {
    let modeles;
    try {
        modeles = await appel("GET", `/api/postes/${poste.id}/bibliotheque`);
    } catch (e) {
        return toast(e instanceof HorsLigne ? "La bibliothèque demande du réseau." : e.message, "warning");
    }
    const detail = async (m) => {
        try {
            return await appel("GET", `/api/postes/${poste.id}/bibliotheque/${m.id}`);
        } catch (e) {
            toast(e instanceof HorsLigne ? "Pas de réseau." : e.message, "error");
            return null;
        }
    };
    feuille("Bibliothèque des bilans", (fermer) => {
        const recherche = h("input", { class: "input", type: "search", placeholder: "Rechercher un bilan ou un champ",
                                       autocomplete: "off", "data-pas-focus": "1" });
        const liste = h("div", { class: "liste mt" });
        const utiliser = async (m) => {
            const d = await detail(m);
            if (!d) return;
            const id = await poste.creer("bilan", { nom: d.nom.slice(0, 60), ordre: bilansDuPoste(poste).length, blocs: d.blocs });
            toast(`« ${d.nom} » copié dans la main courante.`, "success");
            fermer();
            location.hash = `#/p/${poste.id}/bilans/${id}`;
        };
        const filtrer = () => {
            const q = recherche.value.trim().toLowerCase();
            const trouves = modeles.filter((m) => !q || `${m.nom} ${m.champs.join(" ")}`.toLowerCase().includes(q));
            vider(liste, trouves.length ? trouves.map((m) => h("div", { class: "ligne outils" },
                h("div", { class: "ligne-corps" },
                    h("div", { class: "ligne-titre" }, m.nom),
                    h("div", { class: "ligne-sous" }, [m.auteur, new Date(m.cree_le).toLocaleDateString("fr-FR")].filter(Boolean).join(" · ")),
                    h("div", { class: "ligne-sous" }, m.champs.join(" · "))),
                h("button", { type: "button", class: "btn btn-ghost btn-sm", "aria-label": "Aperçu", onclick: async () => {
                    const d = await detail(m);
                    if (d) apercuBilan({ id: "", donnees: d });
                } }, icone("eye")),
                h("button", { type: "button", class: "btn btn-primary btn-sm", onclick: () => utiliser(m) }, "Copier")))
                : h("div", { class: "vide" }, modeles.length ? "Aucun bilan ne correspond." : "La bibliothèque est vide pour l'instant."));
        };
        recherche.addEventListener("input", filtrer);
        filtrer();
        return h("div", null,
            h("p", { class: "petit muted mb" }, "Bilans enregistrés par les chefs de poste. Vous en copiez un dans votre main courante, puis vous l'adaptez."),
            modeles.length > 5 ? recherche : null, liste);
    });
}

export async function vueBilans({ vue, signal, poste }) {
    const chef = poste.estChef && !poste.verrouille;
    const reordonner = async (bilans, i, j) => {
        [bilans[i], bilans[j]] = [bilans[j], bilans[i]];
        for (const [ordre, b] of bilans.entries()) if (b.donnees.ordre !== ordre) await poste.maj("bilan", b.id, { ordre });
    };
    const dessiner = () => {
        const bilans = bilansDuPoste(poste);
        vider(vue,
            h("div", { class: "titre-vue" }, h("a", { class: "retour", href: `#/p/${poste.id}/poste`, "aria-label": "Retour" }, icone("arrow-left")),
                icone("ui-checks-grid"), "Bilans personnalisés"),
            h("p", { class: "muted mb" }, chef
                ? "Composez les formulaires que vos équipiers rempliront à chaque intervention. Ils peuvent toujours choisir l'intervention vierge."
                : "Bilans préparés par le chef de poste, proposés à chaque nouvelle intervention. Seul le chef peut les modifier."),
            bilans.length ? h("div", { class: "liste mb" }, bilans.map((b, i) => h("div", { class: "ligne outils" },
                h("a", { class: "ligne-corps", href: `#/p/${poste.id}/bilans/${b.id}` },
                    h("div", { class: "ligne-titre" }, b.donnees.nom || "Bilan sans nom"),
                    h("div", { class: "ligne-sous" }, resume(b.donnees.blocs))),
                chef ? h("button", { type: "button", class: "btn btn-ghost btn-sm", "aria-label": "Monter", disabled: i === 0,
                    onclick: () => reordonner(bilans, i, i - 1) }, icone("arrow-up")) : null,
                chef ? h("button", { type: "button", class: "btn btn-ghost btn-sm", "aria-label": "Descendre", disabled: i === bilans.length - 1,
                    onclick: () => reordonner(bilans, i, i + 1) }, icone("arrow-down")) : null,
                h("button", { type: "button", class: "btn btn-ghost btn-sm", "aria-label": "Aperçu", onclick: () => apercuBilan(b) }, icone("eye")))))
                : h("div", { class: "vide" }, icone("ui-checks-grid"), "Aucun bilan : les interventions utilisent le formulaire standard."),
            chef ? h("button", { type: "button", class: "btn btn-primary btn-lg btn-bloc", onclick: () => nouveauBilan(poste) },
                icone("plus-circle"), " Nouveau bilan") : null);
    };
    dessiner();
    poste.addEventListener("maj", debounce(() => { if (!signal.aborted) dessiner(); }, 150), { signal });
}

// ── Editeur d'un bilan (chef de poste) ──────────────────────────────────

function descriptionBloc(b) {
    if (b.type === "titre") return "Titre de section";
    const morceaux = [TYPES[b.type].libelle];
    if (b.type === "choix") {
        morceaux.push(`${b.options.length} option(s)`, b.multiple ? "choix multiple" : "choix unique");
        if (b.quantites) morceaux.push("quantités");
        if (b.role) morceaux.push(b.role === "motifs" ? "motifs" : "gestes");
    }
    if (b.unite) morceaux.push(b.unite);
    if (b.type === "texte") morceaux.push(b.long ? "plusieurs lignes" : "une ligne");
    if (b.recueillir) morceaux.push("à recueillir");
    return morceaux.join(" · ");
}

// Ne garde que les cles prevues pour le type (le serveur refuse le reste)
function nettoyer(b) {
    const propre = { id: b.id, type: b.type, libelle: b.libelle.trim() };
    if (b.type === "titre") return propre;
    Object.assign(propre, { aide: (b.aide || "").trim(), recueillir: !!b.recueillir });
    if (b.type === "choix") {
        const multiple = !!b.multiple || !!b.role;
        Object.assign(propre, { role: b.role || "", multiple, quantites: multiple && !b.role && !!b.quantites, options: b.options,
            defaut: multiple ? (Array.isArray(b.defaut) ? b.defaut : []).filter((o) => b.options.includes(o))
                : (b.options.includes(b.defaut) ? b.defaut : "") });
    } else if (b.type === "nombre") Object.assign(propre, { unite: (b.unite || "").trim(), defaut: (b.defaut || "").trim() });
    else if (b.type === "texte") Object.assign(propre, { long: !!b.long, defaut: b.defaut || "" });
    else if (b.type === "ouinon") propre.defaut = b.defaut || "";
    return propre;
}

function editerBloc(source, rolesPris, enregistrer) {
    const b = structuredClone(source);
    feuille(source.libelle ? `Modifier : ${source.libelle}` : TYPES[b.type].libelle, (fermer) => {
        const libelle = h("input", { class: "input", value: b.libelle, maxlength: 80,
                                     placeholder: b.type === "titre" ? "Ex. : Constantes" : "Ex. : Température" });
        libelle.addEventListener("input", () => { b.libelle = libelle.value; });
        const morceaux = [champ(b.type === "titre" ? "Titre" : "Libellé", libelle)];
        if (b.type !== "titre") {
            const aide = h("input", { class: "input", value: b.aide || "", maxlength: 200, placeholder: "Consigne affichée sous le champ" });
            aide.addEventListener("input", () => { b.aide = aide.value; });
            morceaux.push(champ("Aide", aide, { facultatif: true }));
        }
        if (b.type === "choix") {
            const options = h("textarea", { class: "textarea", rows: 6, value: (b.options || []).join("\n"), placeholder: "Une option par ligne" });
            const lireOptions = () => [...new Set(options.value.split("\n").map((o) => o.trim().slice(0, 60)).filter(Boolean))].slice(0, OPTIONS_MAX);
            const zoneDefaut = h("div");
            const dessinerDefaut = () => {
                b.options = lireOptions();
                const multiple = b.multiple || !!b.role;
                b.defaut = multiple ? (Array.isArray(b.defaut) ? b.defaut : []).filter((o) => b.options.includes(o))
                    : (b.options.includes(b.defaut) ? b.defaut : "");
                vider(zoneDefaut, b.options.length ? champ("Présélectionné", multiple
                    ? choixMultiples(b.options, b.defaut, (v) => { b.defaut = v; })
                    : choixUnique(b.options.map((o) => [o, o]), b.defaut, (v) => { b.defaut = v; }),
                { facultatif: true, aide: "Déjà coché quand l'équipier ouvre le bilan." }) : null);
            };
            options.addEventListener("input", debounce(dessinerDefaut, 300));
            const mode = segments([["unique", "Choix unique"], ["multiple", "Choix multiple"]], b.multiple ? "multiple" : "unique", (v) => {
                b.multiple = v === "multiple";
                visibilite();
                dessinerDefaut();
            });
            const quantites = interrupteur("Compter les quantités", "×2, ×3… pour le matériel par exemple", !!b.quantites, (v) => { b.quantites = v; });
            const role = h("select", { class: "select" }, ROLES.map(([v, l]) =>
                h("option", { value: v, selected: (b.role || "") === v, disabled: !!v && rolesPris.has(v) }, l)));
            role.addEventListener("change", () => {
                b.role = role.value;
                visibilite();
                dessinerDefaut();
            });
            const blocMode = h("div", { class: "field" }, mode);
            const visibilite = () => {
                blocMode.hidden = !!b.role;
                quantites.hidden = !b.multiple || !!b.role;
            };
            visibilite();
            dessinerDefaut();
            morceaux.push(champ("Options", options, { aide: `Une par ligne, ${OPTIONS_MAX} au plus.` }),
                champ("Utilisé comme", role, { aide: "Motifs et gestes sont repris comme dans le formulaire standard (un geste « DAE » coche la synthèse). Un seul de chaque par bilan." }),
                blocMode, quantites, zoneDefaut);
        } else if (b.type === "nombre") {
            const unite = h("input", { class: "input", value: b.unite || "", maxlength: 15, placeholder: "°C, g/L, /10…" });
            unite.addEventListener("input", () => { b.unite = unite.value; });
            const defaut = h("input", { class: "input", value: b.defaut || "", inputmode: "decimal" });
            defaut.addEventListener("input", () => { b.defaut = defaut.value; defaut.classList.toggle("erreur", !!defaut.value.trim() && !RE_NOMBRE.test(defaut.value.trim())); });
            morceaux.push(h("div", { class: "fgrid toujours" }, champ("Unité", unite, { facultatif: true }), champ("Valeur par défaut", defaut, { facultatif: true })));
        } else if (b.type === "texte") {
            const zoneDefaut = h("div");
            const dessinerDefaut = () => {
                const defaut = h(b.long ? "textarea" : "input", { class: b.long ? "textarea" : "input", rows: b.long ? 3 : null, value: b.defaut || "", maxlength: 500 });
                defaut.addEventListener("input", () => { b.defaut = defaut.value; });
                vider(zoneDefaut, champ("Texte par défaut", defaut, { facultatif: true }));
            };
            morceaux.push(h("div", { class: "field" }, segments([["court", "Une ligne"], ["long", "Plusieurs lignes"]], b.long ? "long" : "court",
                (v) => { b.long = v === "long"; dessinerDefaut(); })), zoneDefaut);
            dessinerDefaut();
        } else if (b.type === "ouinon") {
            morceaux.push(champ("Par défaut", segments([["", "Aucun"], ["Oui", "Oui"], ["Non", "Non"]], b.defaut || "", (v) => { b.defaut = v; })));
        }
        if (b.type !== "titre") {
            morceaux.push(interrupteur("À recueillir", "Alerte si le champ reste vide, sans bloquer la saisie", !!b.recueillir, (v) => { b.recueillir = v; }));
        }
        morceaux.push(h("div", { class: "rangee-btn mt" },
            h("button", { type: "button", class: "btn btn-outline", onclick: fermer }, "Annuler"),
            h("button", { type: "button", class: "btn btn-primary", onclick: () => {
                if (!b.libelle.trim()) { libelle.focus(); return toast("Indiquez le libellé.", "warning"); }
                if (b.type === "choix" && !b.options.length) return toast("Ajoutez au moins une option.", "warning");
                if (b.type === "nombre" && b.defaut && !RE_NOMBRE.test(b.defaut.trim())) return toast("La valeur par défaut doit être un nombre.", "warning");
                enregistrer(nettoyer(b));
                fermer();
            } }, icone("check2"), " Enregistrer")));
        return h("div", null, morceaux);
    });
}

function choisirType(blocs, enregistrer) {
    feuille("Ajouter un bloc", (fermer) => h("div", { class: "liste" }, Object.entries(TYPES).map(([type, t]) =>
        h("button", { type: "button", class: "ligne", onclick: () => {
            fermer();
            const b = { id: nouvelId(blocs), type, libelle: "" };
            if (type === "choix") Object.assign(b, { multiple: true, options: [], defaut: [] });
            editerBloc(b, new Set(blocs.map((x) => x.role).filter(Boolean)), enregistrer);
        } }, icone(t.icone),
            h("div", { class: "ligne-corps" }, h("div", { class: "ligne-titre" }, t.libelle), h("div", { class: "ligne-sous" }, t.aide)),
            icone("chevron-right")))));
}

function versBibliotheque(poste, bilan) {
    const d = bilan.donnees;
    if (!champsDe(d.blocs).length) return toast("Ajoutez au moins un champ avant d'enregistrer le bilan.", "warning");
    feuille("Enregistrer dans la bibliothèque", (fermer) => {
        const nom = h("input", { class: "input", value: d.nom || "", maxlength: 60 });
        const bouton = h("button", { type: "button", class: "btn btn-primary btn-bloc mt", onclick: async () => {
            if (!nom.value.trim()) return toast("Donnez un nom au bilan.", "warning");
            bouton.disabled = true;
            try {
                await appel("POST", `/api/postes/${poste.id}/bibliotheque`, { nom: nom.value.trim(), blocs: d.blocs });
                toast("Bilan enregistré dans la bibliothèque.", "success");
                fermer();
            } catch (e) {
                toast(e instanceof HorsLigne ? "Pas de réseau : réessayez plus tard." : e.message, "warning");
                if (e instanceof ErreurApi && e.raison === "nom") nom.focus();
            } finally {
                bouton.disabled = false;
            }
        } }, icone("cloud-arrow-up"), " Enregistrer");
        return h("div", null,
            h("p", { class: "mb" }, "Tous les chefs de poste pourront copier ce bilan dans leur main courante."),
            h("p", { class: "petit muted mb" }, "Un bilan enregistré ne change plus : pour le corriger, enregistrez-en un nouveau sous un autre nom. Aucune donnée de victime n'est envoyée."),
            champ("Nom dans la bibliothèque", nom), bouton);
    });
}

export async function vueEditeurBilan({ vue, signal, poste, params }) {
    const id = params[0];
    const el = () => poste.elements.get(id);
    if (!el() || el().supprime) {
        toast("Bilan introuvable.", "warning");
        location.hash = `#/p/${poste.id}/bilans`;
        return;
    }
    const modifiable = poste.estChef && !poste.verrouille;
    let blocs = structuredClone(el().donnees.blocs || []);
    const sauverNom = patcheur((c) => poste.maj("bilan", id, c), signal, 500);
    const zone = h("div", { class: "liste" });
    const compteur = h("span", { class: "compteur" });
    const enregistrer = () => {
        poste.maj("bilan", id, { blocs: structuredClone(blocs) });
        dessinerBlocs();
    };
    const rolesPris = (sauf) => new Set(blocs.filter((x) => x !== sauf).map((x) => x.role).filter(Boolean));
    const dessinerBlocs = () => {
        compteur.textContent = blocs.length;
        vider(zone, blocs.length ? blocs.map((b, i) => h("div", { class: "ligne bloc-carte outils" + (b.type === "titre" ? " bloc-titre" : "") },
            icone(TYPES[b.type].icone),
            h("div", { class: "ligne-corps", role: modifiable ? "button" : null, tabindex: modifiable ? 0 : null,
                onclick: modifiable ? () => editerBloc(b, rolesPris(b), (nb) => { blocs[i] = nb; enregistrer(); }) : null },
                h("div", { class: "ligne-titre" }, b.libelle),
                h("div", { class: "ligne-sous" }, descriptionBloc(b))),
            modifiable ? [
                h("button", { type: "button", class: "btn btn-ghost btn-sm", "aria-label": "Monter", disabled: i === 0,
                    onclick: () => { [blocs[i - 1], blocs[i]] = [blocs[i], blocs[i - 1]]; enregistrer(); } }, icone("arrow-up")),
                h("button", { type: "button", class: "btn btn-ghost btn-sm", "aria-label": "Descendre", disabled: i === blocs.length - 1,
                    onclick: () => { [blocs[i + 1], blocs[i]] = [blocs[i], blocs[i + 1]]; enregistrer(); } }, icone("arrow-down")),
                h("button", { type: "button", class: "btn btn-ghost btn-sm", "aria-label": "Supprimer le bloc", onclick: async () => {
                    if (!(await confirmer(`Supprimer « ${b.libelle} » ?`, "Les valeurs déjà saisies dans les interventions sont conservées.",
                        { libelle: "Supprimer", danger: true }))) return;
                    blocs.splice(blocs.indexOf(b), 1);
                    enregistrer();
                } }, icone("trash")),
            ] : null))
            : h("div", { class: "vide" }, icone("ui-checks"), "Aucun bloc pour l'instant."));
    };

    const nom = h("input", { class: "input", value: el().donnees.nom || "", maxlength: 60, disabled: !modifiable });
    nom.addEventListener("input", () => sauverNom({ nom: nom.value.trim() }));
    vider(vue,
        h("div", { class: "titre-vue" }, h("a", { class: "retour", href: `#/p/${poste.id}/bilans`, "aria-label": "Retour" }, icone("arrow-left")),
            icone("clipboard2-check"), modifiable ? "Modifier le bilan" : "Bilan"),
        h("div", { class: "section" }, champ("Nom du bilan", nom)),
        h("div", { class: "section" },
            h("div", { class: "fsec" }, icone("ui-checks"), "Blocs", compteur),
            h("p", { class: "aide mb" }, "L'identité (avec la recherche par dossard), l'heure d'arrivée, les photos et le départ sont toujours là : le bilan remplace la partie « prise en charge »."),
            zone,
            modifiable ? h("button", { type: "button", class: "btn btn-outline btn-bloc mt", "data-c": "blue",
                onclick: () => choisirType(blocs, (nb) => { blocs.push(nb); enregistrer(); }) }, icone("plus-circle"), " Ajouter un bloc") : null),
        h("div", { class: "rangee-btn" },
            h("button", { type: "button", class: "btn btn-outline", "data-c": "blue", onclick: () => apercuBilan(el()) }, icone("eye"), " Aperçu"),
            modifiable ? h("button", { type: "button", class: "btn btn-outline", "data-c": "blue", onclick: async () => {
                const copie = await poste.creer("bilan", { nom: `${el().donnees.nom || "Bilan"} (copie)`.slice(0, 60),
                    ordre: bilansDuPoste(poste).length, blocs: structuredClone(blocs) });
                toast("Bilan dupliqué.", "success");
                location.hash = `#/p/${poste.id}/bilans/${copie}`;
            } }, icone("copy"), " Dupliquer") : null),
        modifiable ? h("button", { type: "button", class: "btn btn-outline btn-bloc mt", "data-c": "blue",
            onclick: () => versBibliotheque(poste, el()) }, icone("cloud-arrow-up"), " Enregistrer dans la bibliothèque") : null,
        modifiable ? h("button", { type: "button", class: "btn btn-outline btn-bloc mt", "data-c": "red", onclick: async () => {
            if (!(await confirmer("Supprimer ce bilan ?", "Il ne sera plus proposé. Les interventions déjà saisies gardent leurs valeurs.",
                { libelle: "Supprimer", danger: true }))) return;
            await poste.supprimer("bilan", id);
            location.hash = `#/p/${poste.id}/bilans`;
        } }, icone("trash"), " Supprimer ce bilan") : null);
    dessinerBlocs();

    // Modification faite depuis un autre telephone du chef
    poste.addEventListener("maj", (e) => {
        if (!e.detail.elements || !e.detail.elements.includes(id)) return;
        const courant = el();
        if (!courant || courant.supprime) { location.hash = `#/p/${poste.id}/bilans`; return; }
        if (JSON.stringify(courant.donnees.blocs || []) !== JSON.stringify(blocs)) {
            blocs = structuredClone(courant.donnees.blocs || []);
            dessinerBlocs();
        }
        if (document.activeElement !== nom) nom.value = courant.donnees.nom || "";
    }, { signal });
}
