// Validation de fin de poste : verifications, heures de fin du DPS et de
// retour au local, presence, signature du chef, signature de l'organisateur
// (qui ne voit que la synthese), verrouillage.

import { manquantsBilan } from "./bilans.js";
import { apercuSignature, zoneSignature } from "./signature.js";
import { casesSynthese } from "./vues.js";
import { identiteManquante } from "./intervention.js";
import { champ, confirmer, dateFr, h, icone, nomComplet, toast, vider } from "./ui.js";

export async function vueValidation({ vue, signal, poste }) {
    // Navigation retablie des que l'on quitte l'ecran (« Mes postes »...)
    signal.addEventListener("abort", () => document.body.classList.remove("sans-navigation"));
    if (!poste.estChef) {
        vider(vue, h("div", { class: "alert alert-info" }, icone("info-circle"), "Seul le chef de poste peut valider la main courante."));
        return;
    }
    if (poste.verrouille) return ecranFini(vue, poste);
    if (navigator.onLine) { try { await poste.chargerContexte(); } catch (e) { /* hors ligne */ } }

    const resultat = {};
    const d = poste.d;
    const numerique = d.presence === "numerique";
    const etapes = ["verif", "heures", ...(numerique ? ["presence"] : []), "chef", "organisateur"];
    let index = 0;

    const cadre = (contenu) => vider(vue,
        h("div", { class: "titre-vue" },
            h("button", { type: "button", class: "retour", "aria-label": "Retour", onclick: () => {
                if (index === 0) location.hash = `#/p/${poste.id}/poste`; else { index -= 1; afficher(); }
            } }, icone("arrow-left")), "Valider la main courante"),
        h("div", { class: "etapes" }, etapes.map((_, i) => h("span", { class: i < index ? "faite" : i === index ? "active" : "" }))),
        contenu);

    const afficher = () => {
        // Ecran tendu a l'organisateur : ni navigation ni menu vers la main
        // courante (le bouton retour reste pour le chef de poste)
        document.body.classList.toggle("sans-navigation", etapes[index] === "organisateur");
        ({ verif, heures, presence, chef, organisateur })[etapes[index]]();
    };
    const suivant = () => { index += 1; afficher(); window.scrollTo(0, 0); };

    function verif() {
        const lignes = [];
        let bloquant = false;
        const ligne = (etat, texte, lien) => h("div", { class: "verif" },
            icone(etat === "ok" ? "check-circle-fill ok" : etat === "ko" ? "x-circle-fill ko" : "exclamation-triangle-fill attention"),
            h("div", { class: "grandit" }, texte, lien ? [" ", h("a", { href: lien }, "Corriger")] : null));
        const inters = poste.interventions();
        const enCours = inters.filter((i) => i.donnees.statut !== "terminee");
        if (enCours.length) { bloquant = true; lignes.push(ligne("ko", `${enCours.length} intervention(s) encore en cours : terminez-les.`, `#/p/${poste.id}`)); }
        else lignes.push(ligne("ok", `${inters.length} intervention(s), toutes terminées.`));
        const manquePoste = [["manif_nature", "nature de la manifestation"], ["manif_lieu", "lieu"], ["date", "date"], ["nature", "nature du DPS"]]
            .filter(([k]) => !d[k]).map(([, l]) => l);
        if (manquePoste.length) { bloquant = true; lignes.push(ligne("ko", `Données du poste à compléter : ${manquePoste.join(", ")}.`, `#/p/${poste.id}/poste`)); }
        // Fin du DPS et retour au local : demandes a l'etape suivante
        const horaires = [["h_debut", "début du DPS"], ["h_depart_local", "départ du local"]]
            .filter(([k]) => !d[k]).map(([, l]) => l);
        if (horaires.length) lignes.push(ligne("attention", `Horaires non renseignés : ${horaires.join(", ")}.`, `#/p/${poste.id}/poste`));
        if (!d.chef_poste) lignes.push(ligne("attention", "Chef de poste non indiqué.", `#/p/${poste.id}/equipe`));
        const membres = poste.membres();
        if (!membres.length) lignes.push(ligne("attention", "Aucun intervenant dans l'équipe.", `#/p/${poste.id}/equipe`));
        else lignes.push(ligne("ok", `${membres.length} intervenant(s) dans l'équipe.`));
        const incompletes = inters.filter((i) => identiteManquante(i.donnees, d.date).length);
        if (incompletes.length) lignes.push(ligne("attention", `${incompletes.length} identité(s) incomplète(s) : N° ${incompletes.map((i) => i.numero || "…").join(", ")}.`));
        const bilansIncomplets = inters.filter((i) => {
            const bilan = i.donnees.bilan_id && !i.donnees.fiche_bilan ? poste.elements.get(i.donnees.bilan_id) : null;
            return bilan && manquantsBilan(bilan, i.donnees).length;
        });
        if (bilansIncomplets.length) lignes.push(ligne("attention", `${bilansIncomplets.length} bilan(s) avec des champs à recueillir vides : N° ${bilansIncomplets.map((i) => i.numero || "…").join(", ")}.`));
        const autres = (poste.contexte.appareils || []).filter((a) => a.personne && a.personne !== poste.moi.personne
            && Date.now() - new Date(a.vu_le).getTime() > 10 * 60000);
        for (const a of autres) lignes.push(ligne("attention", `${a.personne} n'a pas synchronisé depuis ${new Date(a.vu_le).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })} : ses saisies faites hors ligne seront refusées après la validation.`));
        if (!navigator.onLine) lignes.push(ligne("attention", "Pas de réseau : la validation partira dès que possible ; la main courante sera bloquée sur ce téléphone dès maintenant."));
        cadre(h("div", null, h("div", { class: "section" }, h("div", { class: "fsec" }, icone("list-check"), "Vérifications"), lignes),
            h("button", { type: "button", class: "btn btn-primary btn-lg btn-bloc", disabled: bloquant, onclick: suivant }, "Continuer", icone("arrow-right"))));
    }

    // Heures reelles de fin, obligatoires : preremplies avec ce qui est connu
    // (prevu par OPE ou saisi sur la fiche du poste), a verifier ou corriger
    function heures() {
        const fin = h("input", { class: "input", type: "time", name: "h_fin", value: resultat.h_fin || poste.d.h_fin || "" });
        const retour = h("input", { class: "input", type: "time", name: "h_retour_local",
            value: resultat.h_retour_local || poste.d.h_retour_local || "" });
        cadre(h("div", null, h("div", { class: "section" },
            h("div", { class: "fsec" }, icone("clock"), "Fin du poste"),
            h("p", { class: "muted mb" }, "Heures réelles : vérifiez-les ou corrigez-les."),
            h("div", { class: "fgrid toujours" },
                champ("Fin du DPS", fin, { requis: true }),
                champ("Retour au local", retour, { requis: true }))),
            h("button", { type: "button", class: "btn btn-primary btn-lg btn-bloc", onclick: async () => {
                if (!fin.value || !retour.value) return toast("Indiquez l'heure de fin du DPS et l'heure de retour au local.", "warning");
                resultat.h_fin = fin.value;
                resultat.h_retour_local = retour.value;
                // Enregistrees tout de suite : la synthese montree a l'organisateur
                // calcule la duree du poste avec l'heure de fin reelle
                if (fin.value !== poste.d.h_fin || retour.value !== poste.d.h_retour_local) {
                    await poste.maj("poste", poste.id, { h_fin: fin.value, h_retour_local: retour.value });
                }
                suivant();
            } }, "Continuer", icone("arrow-right"))));
    }

    function presence() {
        const membres = poste.membres();
        const dessiner = () => {
            const restants = membres.filter((m) => !poste.elements.get(m.id).donnees.signature);
            cadre(h("div", null, h("div", { class: "section" },
                h("div", { class: "fsec" }, icone("pen"), "Feuille de présence"),
                h("p", { class: "muted mb" }, "Chaque intervenant signe sur cet écran."),
                membres.map((m) => {
                    const md = poste.elements.get(m.id).donnees;
                    return h("div", { class: "membre" }, h("div", { class: "membre-nom" }, nomComplet(md)),
                        md.signature ? apercuSignature(md.signature)
                            : h("button", { type: "button", class: "btn btn-outline btn-sm", "data-c": "blue", onclick: () => signerMembre(m, dessiner) }, icone("pen"), " Signer"));
                })),
                h("button", { type: "button", class: "btn btn-primary btn-lg btn-bloc", onclick: async () => {
                    if (restants.length && !(await confirmer("Signatures manquantes", `${restants.map((m) => nomComplet(m.donnees)).join(", ")} n'ont pas signé. Continuer ?`))) return;
                    suivant();
                } }, "Continuer", icone("arrow-right"))));
        };
        dessiner();
    }

    function signerMembre(m, apres) {
        const zone = zoneSignature();
        cadre(h("div", null, h("div", { class: "section" },
            h("div", { class: "fsec" }, icone("pen"), `Signature — ${nomComplet(m.donnees)}`), zone),
            h("div", { class: "rangee-btn" },
                h("button", { type: "button", class: "btn btn-outline", onclick: apres }, "Annuler"),
                h("button", { type: "button", class: "btn btn-green", onclick: async () => {
                    if (zone.vide()) return toast("Signature vide.", "warning");
                    await poste.maj("membre", m.id, { signature: zone.valeur() });
                    apres();
                } }, icone("check2"), " Valider"))));
    }

    function chef() {
        const zone = zoneSignature();
        cadre(h("div", null, h("div", { class: "section" },
            h("div", { class: "fsec" }, icone("star"), "Signature du chef de poste"),
            h("p", { class: "mb" }, h("b", null, poste.moi.personne)),
            zone),
            h("button", { type: "button", class: "btn btn-primary btn-lg btn-bloc", onclick: () => {
                if (zone.vide()) return toast("Signez dans le cadre.", "warning");
                resultat.signature_chef = zone.valeur();
                suivant();
            } }, "Continuer : signature de l'organisateur", icone("arrow-right"))));
    }

    // Ecran tendu a l'organisateur : la synthese seulement, jamais les victimes
    function organisateur() {
        const zone = zoneSignature();
        const nom = h("input", { class: "input", autocapitalize: "characters", autocomplete: "off" });
        const prenom = h("input", { class: "input", autocapitalize: "words", autocomplete: "off" });
        cadre(h("div", { class: "organisateur-synthese" },
            h("div", { class: "section" },
                h("div", { class: "fsec" }, icone("building"), "Synthèse du poste"),
                h("p", { class: "gras" }, d.manif_nature || ""),
                h("p", { class: "muted mb" }, [d.manif_lieu, dateFr(d.date)].filter(Boolean).join(" · ")),
                casesSynthese(poste, false),
                h("p", { class: "petit muted mt" }, "Les informations concernant les personnes prises en charge sont couvertes par le secret professionnel et ne figurent pas ici.")),
            h("div", { class: "section" },
                h("div", { class: "fsec" }, icone("pen"), "Signature de l'organisateur"),
                h("div", { class: "fgrid toujours" },
                    h("div", { class: "field" }, h("label", { class: "label" }, "Nom"), nom),
                    h("div", { class: "field" }, h("label", { class: "label" }, "Prénom"), prenom)),
                zone),
            h("button", { type: "button", class: "btn btn-green btn-lg btn-bloc", onclick: async () => {
                if (nom.value.trim().length < 2) return toast("Indiquez le nom de l'organisateur.", "warning");
                if (zone.vide()) return toast("L'organisateur doit signer.", "warning");
                const ok = await confirmer("Valider définitivement ?",
                    "La main courante sera close : plus personne ne pourra la modifier. Elle sera transmise à l'administration.",
                    { libelle: "Valider définitivement" });
                if (!ok) return;
                Object.assign(resultat, { organisateur_nom: nom.value.trim().toUpperCase(), organisateur_prenom: prenom.value.trim(),
                    signature_organisateur: zone.valeur() });
                await poste.valider(resultat);
                poste.planifier(0);
                ecranFini(vue, poste);
            } }, icone("patch-check"), " Valider la main courante")));
    }

    afficher();
    poste.addEventListener("maj", () => { if (poste.p.statut === "validee" && index > 0) ecranFini(vue, poste); }, { signal });
}

function ecranFini(vue, poste) {
    // L'organisateur peut encore tenir le telephone : pas de navigation vers
    // la main courante, on sort par « Mes postes »
    document.body.classList.add("sans-navigation");
    const envoye = poste.p.statut === "validee";
    vider(vue, h("div", { class: "section verrou" },
        icone(envoye ? "patch-check-fill" : "hourglass-split"),
        h("h2", { class: "mt" }, "Main courante validée"),
        h("p", { class: "muted mt" }, envoye
            ? "Elle est transmise à l'administration et ne peut plus être modifiée. Merci à toute l'équipe !"
            : "Elle partira vers le serveur dès que le réseau le permettra : gardez l'application ouverte quelques instants."),
        h("a", { class: "btn btn-outline mt", href: "#/" }, "Mes postes")));
}
