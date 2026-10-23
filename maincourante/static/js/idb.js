// Petit acces promesse a IndexedDB : tout ce que le telephone sait d'un poste
// y est conserve, pour travailler sans reseau.

const NOM = "alups-mc";
const VERSION = 1;
let ouverture = null;

function base() {
    if (!ouverture) {
        ouverture = new Promise((resoudre, rejeter) => {
            const req = indexedDB.open(NOM, VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                db.createObjectStore("postes", { keyPath: "id" });
                db.createObjectStore("elements", { keyPath: "id" }).createIndex("poste", "poste_id");
                db.createObjectStore("outbox", { keyPath: "op_id" }).createIndex("poste", "poste_id");
                db.createObjectStore("photos", { keyPath: "id" }).createIndex("poste", "poste_id");
                db.createObjectStore("meta", { keyPath: "k" });
            };
            req.onsuccess = () => resoudre(req.result);
            req.onerror = () => rejeter(req.error);
            req.onblocked = () => rejeter(new Error("Base locale bloquée : fermez les autres onglets."));
        });
    }
    return ouverture;
}

function attendre(req) {
    return new Promise((resoudre, rejeter) => {
        req.onsuccess = () => resoudre(req.result);
        req.onerror = () => rejeter(req.error);
    });
}

async function magasin(nom, mode = "readonly") {
    return (await base()).transaction(nom, mode).objectStore(nom);
}

export const idb = {
    async lire(nom, cle) { return attendre((await magasin(nom)).get(cle)); },
    async ecrire(nom, valeur) { return attendre((await magasin(nom, "readwrite")).put(valeur)); },
    async effacer(nom, cle) { return attendre((await magasin(nom, "readwrite")).delete(cle)); },
    async tous(nom) { return attendre((await magasin(nom)).getAll()); },
    async parPoste(nom, posteId) {
        return attendre((await magasin(nom)).index("poste").getAll(posteId));
    },
    async ecrireTous(nom, valeurs) {
        if (!valeurs.length) return;
        const tx = (await base()).transaction(nom, "readwrite");
        const s = tx.objectStore(nom);
        for (const v of valeurs) s.put(v);
        return new Promise((ok, ko) => { tx.oncomplete = ok; tx.onerror = () => ko(tx.error); });
    },
    async effacerPoste(posteId) {
        const db = await base();
        const tx = db.transaction(["elements", "outbox", "photos", "meta"], "readwrite");
        for (const nom of ["elements", "outbox", "photos"]) {
            const s = tx.objectStore(nom);
            const cles = await attendre(s.index("poste").getAllKeys(posteId));
            for (const c of cles) s.delete(c);
        }
        tx.objectStore("meta").delete("participants:" + posteId);
        return new Promise((ok, ko) => { tx.oncomplete = ok; tx.onerror = () => ko(tx.error); });
    },
    async meta(cle) { const r = await this.lire("meta", cle); return r ? r.v : undefined; },
    async metaEcrire(cle, v) { return this.ecrire("meta", { k: cle, v }); },
};
