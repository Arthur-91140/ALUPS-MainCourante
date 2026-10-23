// Administration : connexion par lien signe, confirmations, impression.
// (Aucun script en ligne : la politique de securite des contenus l'interdit.)

const sso = document.getElementById("sso");
if (sso) {
    const message = document.getElementById("sso-message");
    const jeton = new URLSearchParams(location.hash.slice(1)).get("jeton");
    // Le jeton ne doit rester ni dans l'historique ni a l'ecran
    history.replaceState(null, "", location.pathname);
    if (!jeton) {
        message.textContent = "Lien incomplet : ouvrez l'administration depuis ALUPS-OPE.";
    } else {
        fetch(sso.dataset.url, {
            method: "POST", credentials: "same-origin",
            headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jeton }),
        }).then(async (rep) => {
            const donnees = await rep.json().catch(() => ({}));
            if (rep.ok && donnees.redirection) location.replace(donnees.redirection);
            else message.textContent = donnees.erreur || "Connexion refusée.";
        }).catch(() => { message.textContent = "Serveur injoignable."; });
    }
}

document.addEventListener("submit", (e) => {
    const texte = e.target.dataset.confirmer;
    if (texte && !confirm(texte)) e.preventDefault();
});

document.addEventListener("click", (e) => {
    const ligne = e.target.closest("tr[data-href]");
    if (ligne && !e.target.closest("a, button")) location.href = ligne.dataset.href;
    if (e.target.closest("[data-imprimer]")) window.print();
});
