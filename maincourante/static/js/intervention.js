// Ecran d'une intervention : identite, prise en charge, photos, depart.
// Tout s'enregistre au fil de la saisie ; seuls les horaires, le mode de
// depart et le detail sont exiges pour terminer.

import { champsCreation, choisirBilan, formulaireBilan } from "./bilans.js";
import { RACINE } from "./sync.js";
import { actualiserChamps, champHeure, patcheur } from "./vues.js";
import { age, champ, choixMultiples, choixUnique, confirmer, dateFr, debounce, dureeDepuis, feuille, h, heureCourte,
         icone, interrupteur, maintenantLocal, masqueDate, nomComplet, segments, toast, vibrer, vider } from "./ui.js";

const MOTIFS_DEFAUT = ["Plaie", "Dermabrasion", "Brûlure", "Entorse", "Chute de sa hauteur", "Malaise", "Céphalée", "Hypoglycémie"];
const GESTES_DEFAUT = ["Désinfection", "Pansement", "Application de froid", "Immobilisation", "Mise au repos", "Surveillance", "DAE"];
const QUALITES = ["Père", "Mère", "Tuteur légal", "Autre"];
const VECTEURS = ["VPSP Croix Blanche", "VSAV", "Ambulance privée", "SMUR", "Autre"];
const LSP = [["retour", "Retour à la manifestation"], ["propres_moyens", "Par ses propres moyens"], ["proche", "Confié à un proche"]];

let communes = null;
async function chargerCommunes() {
    if (communes !== null) return communes;
    try {
        const rep = await fetch(`${RACINE}/static/data/communes.json`, { credentials: "same-origin" });
        communes = rep.ok ? await rep.json() : {};
    } catch (e) {
        communes = {};
    }
    return communes;
}

export function identiteManquante(d, jour) {
    const manque = [];
    if (!d.nom) manque.push("nom");
    if (!d.prenom) manque.push("prénom");
    if (!d.naissance) manque.push("date de naissance");
    if (!d.adresse) manque.push("adresse");
    if (d.etranger) { if (!d.pays) manque.push("pays"); }
    else { if (!d.cp) manque.push("code postal"); if (!d.ville) manque.push("ville"); }
    if (!d.telephone) manque.push("téléphone");
    const a = age(d.naissance, jour);
    if (a !== null && a < 18) {
        if (!d.rl_nom || !d.rl_prenom) manque.push("représentant légal");
        if (!d.rl_tel) manque.push("tél. du représentant");
        if (!d.rl_qualite) manque.push("qualité du représentant");
    }
    return manque;
}

async function compresser(fichier) {
    try {
        const bmp = await createImageBitmap(fichier, { imageOrientation: "from-image" });
        const echelle = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(bmp.width * echelle);
        canvas.height = Math.round(bmp.height * echelle);
        canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
        bmp.close && bmp.close();
        return await new Promise((ok) => canvas.toBlob((b) => ok(b || fichier), "image/jpeg", 0.8));
    } catch (e) {
        return fichier;
    }
}

export async function vueIntervention({ vue, signal, poste, params }) {
    const id = params[0];
    let inter = poste.elements.get(id);
    if (!inter || inter.supprime) {
        toast("Intervention introuvable.", "warning");
        location.hash = `#/p/${poste.id}`;
        return;
    }
    const d = () => poste.elements.get(id).donnees;
    const jour = poste.d.date || maintenantLocal();
    const lecture = poste.verrouille;
    const contexte = poste.contexte;
    // Bilan personnalise choisi a la creation ("" : intervention vierge)
    const bilanId = d().bilan_id || "";
    const bilan = bilanId ? poste.elements.get(bilanId) || null : null;
    let formBilan = null;
    const sauver = patcheur((c) => poste.maj("intervention", id, c), signal, 400);
    const cleNouvelle = "nouvelle:" + id;
    const modifier = (c) => {
        sessionStorage.removeItem(cleNouvelle);
        Object.assign(poste.elements.get(id).donnees, c);
        sauver(c);
        majEntete();
        majManques();
    };

    const texte = (nom, attrs = {}) => {
        const el = h(attrs.multiligne ? "textarea" : "input", {
            class: attrs.multiligne ? "textarea" : "input", name: nom, value: d()[nom] || "",
            type: attrs.type || (attrs.multiligne ? null : "text"), rows: attrs.multiligne ? 3 : null,
            inputmode: attrs.inputmode || null, autocomplete: "off", autocapitalize: attrs.autocapitalize || "sentences",
            placeholder: attrs.placeholder || null, enterkeyhint: "next",
        });
        el.addEventListener("input", () => {
            const v = attrs.majuscules ? el.value.toUpperCase() : el.value;
            if (attrs.majuscules && el.value !== v) { const p = el.selectionStart; el.value = v; el.setSelectionRange(p, p); }
            modifier({ [nom]: v });
        });
        return el;
    };

    // ── En-tete collant ─────────────────────────────────────────────────
    const entete = h("div", { class: "inter-entete" });
    const majEntete = () => {
        const dd = d();
        const a = age(dd.naissance, jour);
        const el = poste.elements.get(id);
        // Nom sur toute la largeur, age et duree en dessous : un nom long ne
        // cache plus l'age (mineur) sur les petits ecrans
        vider(entete,
            h("a", { class: "retour btn btn-ghost btn-sm", href: `#/p/${poste.id}`, "aria-label": "Retour" }, icone("arrow-left")),
            h("span", { class: "carte-inter-num" + (dd.statut === "terminee" ? " fini" : "") }, el.numero ? `N°${el.numero}` : "N°…"),
            h("div", { class: "inter-entete-corps" },
                h("div", { class: "inter-entete-nom" }, nomComplet(dd) || (dd.dossard ? `Dossard ${dd.dossard}` : "Victime")),
                h("div", { class: "inter-entete-infos" },
                    a !== null ? h("span", { class: "age" + (a < 18 ? " mineur" : "") }, a < 18 ? `${a} ans — MINEUR` : `${a} ans`) : null,
                    dd.statut === "terminee" ? h("span", { class: "badge badge-vert" }, "Terminée")
                        : h("span", { class: "carte-inter-duree" }, dureeDepuis(dd.h_arrivee)))),
            lecture ? null : h("button", { type: "button", class: "btn btn-ghost btn-sm", "aria-label": "Supprimer l'intervention", onclick: supprimer }, icone("trash")));
    };
    const supprimer = async () => {
        if (!(await confirmer("Supprimer cette intervention ?", "Elle disparaîtra de la main courante. La suppression reste tracée dans l'historique.",
            { libelle: "Supprimer", danger: true }))) return;
        sessionStorage.removeItem(cleNouvelle);
        await poste.supprimer("intervention", id);
        toast("Intervention supprimée.", "success");
        location.hash = `#/p/${poste.id}`;
    };

    // ── Identite ────────────────────────────────────────────────────────
    const manques = h("div", { class: "manques" });
    const manquesBilan = h("div", { class: "manques" });
    const majManques = () => {
        if (formBilan) {
            const mb = d().fiche_bilan ? [] : formBilan.manquants();
            vider(manquesBilan, mb.length ? [h("span", { class: "badge badge-orange" }, icone("exclamation-triangle"), " À recueillir :"),
                mb.map((x) => h("span", { class: "badge" }, x))] : null);
        }
        const m = identiteManquante(d(), jour);
        vider(manques, m.length ? [h("span", { class: "badge badge-orange" }, icone("exclamation-triangle"), " À recueillir :"),
            m.map((x) => h("span", { class: "badge" }, x))] : h("span", { class: "badge badge-vert" }, icone("check2"), " Identité complète"));
        const a = age(d().naissance, jour);
        const mineur = a !== null && a < 18;
        blocMineur.hidden = !mineur;
        ageAffiche.textContent = a === null ? "" : mineur ? `${a} ans — MINEUR` : `${a} ans`;
        ageAffiche.className = "aide gras " + (mineur ? "age mineur" : "");
    };

    const naissance = h("input", { class: "input", name: "naissance_fr", value: d().naissance ? dateFr(d().naissance) : "" });
    masqueDate(naissance, (iso) => modifier({ naissance: iso }));
    const ageAffiche = h("div", { class: "aide" });

    const rlQualite = choixUnique(QUALITES.map((q) => [q, q]), d().rl_qualite, (v) => { modifier({ rl_qualite: v }); rlAutre.hidden = v !== "Autre"; });
    rlQualite.dataset.champ = "rl_qualite";
    const rlAutre = champ("Qualité", texte("rl_qualite_autre", { placeholder: "Grand-parent, éducateur…" }));
    rlAutre.hidden = d().rl_qualite !== "Autre";
    const blocMineur = h("div", { class: "alert alert-warning" },
        h("div", { class: "grandit" },
            h("div", { class: "gras mb" }, icone("person-exclamation"), " Victime mineure : représentant légal"),
            h("div", { class: "fgrid toujours" },
                champ("Nom", texte("rl_nom", { autocapitalize: "characters", majuscules: true })),
                champ("Prénom", texte("rl_prenom", { autocapitalize: "words" }))),
            champ("Téléphone", texte("rl_tel", { type: "tel", inputmode: "tel" })),
            champ("Qualité", rlQualite), rlAutre));

    const cp = texte("cp", { inputmode: "numeric" });
    const ville = texte("ville", { autocapitalize: "characters", majuscules: true });
    const villes = h("div", { class: "chips mt" });
    cp.addEventListener("input", async () => {
        vider(villes);
        if (!/^\d{5}$/.test(cp.value)) return;
        const liste = (await chargerCommunes())[cp.value] || [];
        if (liste.length === 1 && !ville.value) { ville.value = liste[0]; modifier({ ville: liste[0] }); }
        else if (liste.length > 1) vider(villes, liste.map((v) => h("button", { type: "button", class: "chip", onclick: () => {
            ville.value = v; modifier({ ville: v }); vider(villes);
        } }, v)));
    });
    const blocFrance = h("div", { class: "fgrid toujours" }, champ("Code postal", cp), champ("Ville", ville));
    const blocEtranger = champ("Pays", texte("pays", { autocapitalize: "words" }));
    const pays = segments([["fr", "France"], ["etr", "Étranger"]], d().etranger ? "etr" : "fr", (v) => {
        modifier({ etranger: v === "etr" });
        blocFrance.hidden = v === "etr"; villes.hidden = v === "etr"; blocEtranger.hidden = v !== "etr";
    });
    blocFrance.hidden = !!d().etranger;
    blocEtranger.hidden = !d().etranger;

    // Recherche dans la liste des participants (courses)
    let zoneDossard = null;
    if (poste.participants.length) {
        const recherche = h("input", { class: "input", type: "search", inputmode: "search", placeholder: "N° de dossard ou nom",
                                       value: d().dossard || "", autocomplete: "off", "data-pas-focus": "1" });
        const sugg = h("div", { class: "suggestions", hidden: true });
        recherche.addEventListener("input", () => {
            const q = recherche.value.trim().toLowerCase();
            if (!q) { sugg.hidden = true; return; }
            const trouves = poste.participants.filter((p) => p.dossard.toLowerCase().startsWith(q)
                || nomComplet(p).toLowerCase().includes(q)).slice(0, 8);
            sugg.hidden = !trouves.length;
            vider(sugg, trouves.map((p) => h("button", { type: "button", onclick: () => {
                const champs = { dossard: p.dossard, nom: p.nom || "", prenom: p.prenom || "", naissance: p.naissance || "",
                    telephone: p.telephone || "", adresse: p.adresse || "", cp: p.cp || "", ville: p.ville || "",
                    pays: p.pays || "", etranger: !!p.etranger };
                for (const [k, v] of Object.entries(champs)) if (!v && d()[k]) delete champs[k];
                modifier(champs);
                recherche.value = p.dossard;
                sugg.hidden = true;
                actualiserChamps(formulaire, d());
                naissance.value = d().naissance ? dateFr(d().naissance) : "";
                pays.majValeur(d().etranger ? "etr" : "fr");
                blocFrance.hidden = !!d().etranger; blocEtranger.hidden = !d().etranger;
                majManques();
                vibrer();
            } }, h("b", null, p.dossard), " — ", nomComplet(p), p.naissance ? h("small", null, ` · né(e) le ${dateFr(p.naissance)}`) : null)));
        });
        recherche.addEventListener("change", () => { if (/^\S+$/.test(recherche.value)) modifier({ dossard: recherche.value.trim() }); });
        zoneDossard = h("div", { class: "field" }, h("label", { class: "label" }, icone("123"), " Participant (dossard)"), recherche, sugg);
    }

    const sectionIdentite = h("div", { class: "section" },
        h("div", { class: "fsec" }, icone("person-vcard"), "Identité"),
        manques, zoneDossard,
        h("div", { class: "fgrid toujours" },
            champ("Nom", texte("nom", { autocapitalize: "characters", majuscules: true })),
            champ("Prénom", texte("prenom", { autocapitalize: "words" }))),
        champ("Date de naissance", naissance), ageAffiche, blocMineur,
        champ("Adresse", texte("adresse", { placeholder: "N° et rue" })),
        h("div", { class: "field" }, pays), blocFrance, villes, blocEtranger,
        champ("Téléphone", texte("telephone", { type: "tel", inputmode: "tel" })),
        champ("Remarque particulière", texte("remarque", { multiligne: true }), { facultatif: true }));

    // ── Prise en charge ─────────────────────────────────────────────────
    const arrivee = champHeure(d().h_arrivee, (v) => modifier({ h_arrivee: v }), { nom: "h_arrivee_hm" });
    const motifs = choixMultiples(contexte.motifs || MOTIFS_DEFAUT, d().motifs, (v) => modifier({ motifs: v }));
    const gestes = choixMultiples(contexte.gestes || GESTES_DEFAUT, d().gestes, (v) => modifier({ gestes: v }), "geste");
    const detail = texte("detail", { multiligne: true, placeholder: "Précisions : localisation, circonstances, évolution…" });
    let blocDetail;
    if (bilan) {
        formBilan = formulaireBilan(bilan, d, modifier, { lecture });
        blocDetail = h("div", null, formBilan, champ("Détail", detail, { facultatif: true }));
    } else {
        blocDetail = h("div", null,
            bilanId ? h("div", { class: "alert alert-warning" }, icone("exclamation-triangle"),
                `Le bilan « ${d().bilan_nom || ""} » n'est plus sur ce téléphone : formulaire standard.`) : null,
            h("div", { class: "field" }, h("div", { class: "label" }, "Motif de prise en charge", h("span", { class: "req" }, " *")), motifs),
            champ("Détail", detail),
            h("div", { class: "field" }, h("div", { class: "label" }, "Gestes effectués"), gestes));
    }
    const noteBilan = h("div", { class: "alert alert-info" }, icone("file-earmark-medical"),
        "Le détail sera noté « Voir fiche bilan ». La fiche bilan papier est à joindre à la main courante.");
    const ficheBilan = interrupteur("Fiche bilan réalisée", "Victime grave : le détail est sur la fiche bilan", !!d().fiche_bilan, (v) => {
        modifier({ fiche_bilan: v });
        blocDetail.hidden = v; noteBilan.hidden = !v;
    });
    ficheBilan.input.name = "fiche_bilan";
    blocDetail.hidden = !!d().fiche_bilan;
    noteBilan.hidden = !d().fiche_bilan;
    // Changer de bilan en cours de saisie : on garde ce qui existe dans le
    // nouveau formulaire, le reste est efface apres confirmation.
    const changerBilan = async () => {
        const choix = await choisirBilan(poste, { actuel: d().bilan_id || "" });
        if (choix === undefined || (choix ? choix.id : "") === (d().bilan_id || "")) return;
        const dd = d();
        const blocs = choix ? choix.donnees.blocs || [] : null;
        const ids = new Set((blocs || []).map((b) => b.id));
        const garde = (dd.valeurs || []).filter((v) => ids.has(v.b));
        const perdues = (dd.valeurs || []).filter((v) => !ids.has(v.b)).map((v) => v.l);
        const champs = { bilan_id: choix ? choix.id : "", bilan_nom: choix ? choix.donnees.nom || "" : "", valeurs: garde };
        for (const role of ["motifs", "gestes"]) {
            if (blocs && !blocs.some((b) => b.role === role) && (dd[role] || []).length) {
                perdues.push(role === "motifs" ? "motifs" : "gestes");
                champs[role] = [];
            }
        }
        if (perdues.length && !(await confirmer("Changer de bilan ?", `Ces valeurs seront effacées : ${perdues.join(", ")}.`,
            { libelle: "Changer", danger: true }))) return;
        if (choix) {
            const defaut = champsCreation(choix);
            const deja = new Set(garde.map((v) => v.b));
            champs.valeurs = [...garde, ...defaut.valeurs.filter((v) => !deja.has(v.b))];
            for (const role of ["motifs", "gestes"]) {
                if (defaut[role] && !(champs[role] ?? dd[role] ?? []).length) champs[role] = defaut[role];
            }
        }
        modifier(champs);
        sauver.vider();
        window.dispatchEvent(new HashChangeEvent("hashchange"));
    };
    const ligneBilan = bilanId || poste.liste("bilan").length ? h("div", { class: "bilan-choisi" }, icone("clipboard2-check"),
        h("span", null, bilan ? h("b", null, bilan.donnees.nom || "Bilan") : bilanId ? d().bilan_nom : "Intervention vierge"),
        lecture ? null : h("button", { type: "button", class: "btn btn-ghost btn-sm", onclick: changerBilan }, icone("arrow-repeat"), " Changer")) : null;
    const sectionPEC = h("div", { class: "section", id: "pec" },
        h("div", { class: "fsec" }, icone("heart-pulse"), "Prise en charge"),
        ligneBilan, manquesBilan,
        champ("Heure d'arrivée", arrivee, { requis: true }),
        ficheBilan, noteBilan, h("div", { class: "mt" }, blocDetail));

    // ── Photos ──────────────────────────────────────────────────────────
    const grille = h("div", { class: "photos" });
    const dessinerPhotos = () => {
        const fichier = h("input", { type: "file", accept: "image/*", capture: "environment", multiple: true });
        fichier.addEventListener("change", async () => {
            for (const f of fichier.files) await poste.ajouterPhoto(id, await compresser(f));
            sessionStorage.removeItem(cleNouvelle);
            toast("Photo ajoutée.", "success");
        });
        vider(grille,
            lecture ? null : h("label", { class: "ajout-photo" }, icone("camera-fill"), "Photo", fichier),
            poste.photosDe(id).map((ph) => h("button", { type: "button", class: "photo", onclick: () => voirPhoto(ph) },
                h("img", { src: poste.urlPhoto(ph), alt: "Photo de l'intervention", loading: "lazy" }),
                h("span", { class: "etat" }, ph.envoyee ? "" : "⏳"))));
    };
    const voirPhoto = (ph) => feuille("Photo", (fermer) => h("div", null,
        h("img", { class: "photo-plein", src: poste.urlPhoto(ph), alt: "Photo" }),
        h("p", { class: "petit muted mt" }, [ph.cree_par, ph.cree_le && new Date(ph.cree_le).toLocaleTimeString("fr-FR")].filter(Boolean).join(" · ")),
        lecture ? null : h("button", { type: "button", class: "btn btn-outline btn-bloc mt", "data-c": "red", onclick: async () => {
            if (!(await confirmer("Supprimer la photo ?", "", { libelle: "Supprimer", danger: true }))) return;
            try { await poste.supprimerPhoto(ph.id); fermer(); } catch (e) { toast(e.message, "error"); }
        } }, icone("trash"), " Supprimer")));
    dessinerPhotos();
    const sectionPhotos = h("div", { class: "section" },
        h("div", { class: "fsec" }, icone("camera"), "Photos", h("span", { class: "muted" }, "(non imprimées)")), grille);

    // ── Depart ──────────────────────────────────────────────────────────
    const blocLSP = h("div", { class: "field" }, choixUnique(LSP, d().depart_lsp, (v) => modifier({ depart_lsp: v })));
    blocLSP.firstChild.dataset.champ = "depart_lsp";
    const vecteurAutre = champ("Préciser", texte("evac_vecteur_autre"));
    vecteurAutre.hidden = d().evac_vecteur !== "Autre";
    const vecteur = choixUnique(VECTEURS.map((v) => [v, v]), d().evac_vecteur, (v) => { modifier({ evac_vecteur: v }); vecteurAutre.hidden = v !== "Autre"; });
    vecteur.dataset.champ = "evac_vecteur";
    const blocEVAC = h("div", null, h("div", { class: "field" }, h("div", { class: "label" }, "Évacuation par"), vecteur), vecteurAutre,
        champ("Destination", texte("evac_destination", { placeholder: "Hôpital, PMA…" }), { facultatif: true }));
    const blocAutre = champ("Mode de départ", texte("depart_autre", { placeholder: "Préciser" }));
    const majDepart = (m) => { blocLSP.hidden = m !== "LSP"; blocEVAC.hidden = m !== "EVAC"; blocAutre.hidden = m !== "AUTRE"; };
    const mode = segments([["LSP", "LSP"], ["EVAC", "EVAC"], ["AUTRE", "Autre"]], d().depart_mode, (v) => { modifier({ depart_mode: v }); majDepart(v); }, "depart");
    mode.dataset.champ = "depart_mode";
    majDepart(d().depart_mode);
    const depart = champHeure(d().h_depart, (v) => modifier({ h_depart: v }), { nom: "h_depart_hm" });
    const sectionDepart = h("div", { class: "section", id: "depart" },
        h("div", { class: "fsec" }, icone("box-arrow-right"), "Départ"),
        h("div", { class: "field" }, h("div", { class: "label" }, "Mode de départ", h("span", { class: "req" }, " *")), mode,
            h("div", { class: "aide" }, "LSP : laissé sur place · EVAC : évacuation")),
        blocLSP, blocEVAC, blocAutre,
        champ("Heure de départ", depart, { requis: true }));

    // ── Pied : terminer / rouvrir ───────────────────────────────────────
    const pied = h("div", { class: "pied-collant" });
    const terminer = async () => {
        sauver.vider();
        const dd = d();
        const erreurs = [];
        if (!dd.depart_mode) erreurs.push(["depart", "le mode de départ"]);
        if (dd.depart_mode === "AUTRE" && !dd.depart_autre) erreurs.push(["depart", "le mode de départ (préciser)"]);
        if (!dd.fiche_bilan && !(dd.motifs || []).length && !(dd.detail || "").trim() && !(dd.valeurs || []).length) {
            erreurs.push(["pec", bilan ? "au moins un champ du bilan ou le détail" : "le motif ou le détail de l'intervention"]);
        }
        if (!dd.h_arrivee) erreurs.push(["pec", "l'heure d'arrivée"]);
        if (erreurs.length) {
            document.getElementById(erreurs[0][0]).scrollIntoView({ behavior: "smooth", block: "center" });
            return toast("À compléter : " + erreurs.map((e) => e[1]).join(", ") + ".", "warning");
        }
        const manque = identiteManquante(dd, jour);
        const manqueBilan = formBilan && !dd.fiche_bilan ? formBilan.manquants() : [];
        if ((manque.length || manqueBilan.length) && !(await confirmer(manque.length ? "Identité incomplète" : "Bilan incomplet",
            `Manque : ${[...manque, ...manqueBilan].join(", ")}. Terminer quand même ?`, { libelle: "Terminer quand même" }))) return;
        const champs = { statut: "terminee" };
        if (!dd.h_depart) champs.h_depart = maintenantLocal();
        await poste.maj("intervention", id, champs);
        sessionStorage.removeItem(cleNouvelle);
        vibrer();
        toast(`Intervention terminée${champs.h_depart ? ` (départ noté à ${heureCourte(champs.h_depart)})` : ""}.`, "success");
        location.hash = `#/p/${poste.id}`;
    };
    const majPied = () => {
        if (lecture) { pied.hidden = true; return; }
        vider(pied, d().statut === "terminee"
            ? [h("a", { class: "btn btn-outline", href: `#/p/${poste.id}` }, icone("arrow-left"), " Retour"),
               h("button", { type: "button", class: "btn btn-outline", "data-c": "blue", onclick: () => poste.maj("intervention", id, { statut: "en_cours" }) },
                   icone("arrow-counterclockwise"), " Rouvrir")]
            : [h("button", { type: "button", class: "btn btn-green btn-lg", onclick: terminer }, icone("check2-circle"), " Terminer l'intervention")]);
    };

    const formulaire = h("div", null, sectionIdentite, sectionPEC, sectionPhotos, sectionDepart);
    if (lecture) formulaire.querySelectorAll("input, textarea, select, button").forEach((x) => { x.disabled = true; });
    vider(vue, entete,
        lecture ? h("div", { class: "alert alert-info" }, icone("lock"), "Main courante validée : consultation seule.") : null,
        formulaire, pied);
    majEntete();
    majManques();
    majPied();

    // Modifications venues d'un autre telephone (ex. photo prise par un equipier)
    poste.addEventListener("maj", (e) => {
        const det = e.detail;
        const el = poste.elements.get(id);
        if (!el || el.supprime) {
            toast("Cette intervention a été supprimée.", "warning");
            location.hash = `#/p/${poste.id}`;
            return;
        }
        if (det.photos && det.photos.length) dessinerPhotos();
        if (det.elements && det.elements.includes(id)) {
            const dd = el.donnees;
            // Bilan change depuis un autre telephone : on redessine tout
            if ((dd.bilan_id || "") !== bilanId) { window.dispatchEvent(new HashChangeEvent("hashchange")); return; }
            if (formBilan) formBilan.maj();
            actualiserChamps(formulaire, dd);
            if (document.activeElement !== naissance) naissance.value = dd.naissance ? dateFr(dd.naissance) : "";
            arrivee.definir(dd.h_arrivee);
            depart.definir(dd.h_depart);
            motifs.majValeur(dd.motifs);
            gestes.majValeur(dd.gestes);
            ficheBilan.input.checked = !!dd.fiche_bilan;
            blocDetail.hidden = !!dd.fiche_bilan; noteBilan.hidden = !dd.fiche_bilan;
            majDepart(dd.depart_mode);
            majEntete();
            majManques();
            majPied();
        }
    }, { signal });
    const minuterie = setInterval(majEntete, 30000);

    // Une intervention ouverte par erreur et laissee vide disparait
    signal.addEventListener("abort", () => {
        clearInterval(minuterie);
        const el = poste.elements.get(id);
        if (sessionStorage.getItem(cleNouvelle) && el && !el.supprime && !poste.photosDe(id).length) {
            const dd = el.donnees;
            // Les valeurs par defaut du bilan ne comptent pas comme une saisie
            let creation = {};
            try { creation = JSON.parse(sessionStorage.getItem(cleNouvelle)) || {}; } catch (e) { /* ancien format */ }
            const rempli = Object.entries(dd).some(([k, v]) => !["statut", "h_arrivee"].includes(k) && v && (!Array.isArray(v) || v.length)
                && JSON.stringify(v) !== JSON.stringify(creation[k]));
            if (!rempli) { poste.supprimer("intervention", id); toast("Intervention vide abandonnée.", "info"); }
        }
        sessionStorage.removeItem(cleNouvelle);
    });
}
