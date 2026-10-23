import io
import os
import sys
import uuid

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from maincourante import create_app  # noqa: E402

ORIGINE = "https://exemple.test"


@pytest.fixture
def app(tmp_path):
    app = create_app(DATA_DIR=str(tmp_path / "data"), ORIGINE=ORIGINE, DEBUG=False, PREFIX="")
    from maincourante.securite import creer_cle_ope
    creer_cle_ope(app.config["CLE_OPE_FICHIER"])
    return app


class Telephone:
    """Client de test qui se comporte comme l'application (CSRF, origine)."""

    def __init__(self, app):
        self.c = app.test_client()
        self.csrf = None

    def _entetes(self):
        e = {"Origin": ORIGINE}
        if self.csrf:
            e["X-MC-CSRF"] = self.csrf
        return e

    def get(self, url, **kw):
        return self.c.get(url, base_url="https://exemple.test", **kw)

    def post(self, url, json=None, **kw):
        rep = self.c.post(url, json=json, headers=self._entetes(), base_url="https://exemple.test", **kw)
        if rep.is_json and isinstance(rep.json, dict) and rep.json.get("csrf"):
            self.csrf = rep.json["csrf"]
        return rep

    def creer_poste(self, **champs):
        poste_id = str(uuid.uuid4())
        champs = {"manif_nature": "Finale coupe de l'Essonne", "manif_lieu": "Stade Jean Bouin",
                  "date": "2026-10-23", "nature": "DPS", "presence": "numerique",
                  "h_debut": "08:00", "h_fin": "18:00", **champs}
        rep = self.post("/api/postes", json={"id": poste_id, "champs": champs})
        assert rep.status_code == 201, rep.json
        return poste_id, rep.json["poste"]["code"]

    def identite(self, poste_id, role="chef", personne="Jacques DUPOND"):
        return self.post(f"/api/postes/{poste_id}/identite", json={"role": role, "personne": personne})

    def sync(self, poste_id, ops, depuis=0):
        for op in ops:
            op.setdefault("op_id", str(uuid.uuid4()))
        return self.post(f"/api/postes/{poste_id}/sync", json={"depuis": depuis, "ops": ops})


@pytest.fixture
def tel(app):
    return Telephone(app)


@pytest.fixture
def autre_tel(app):
    return Telephone(app)


def image_jpeg(largeur=40, hauteur=30, exif=True):
    from PIL import Image
    im = Image.new("RGB", (largeur, hauteur), (200, 30, 40))
    sortie = io.BytesIO()
    kwargs = {}
    if exif:
        e = Image.Exif()
        e[0x010F] = "Fabricant secret"  # Make
        kwargs["exif"] = e.tobytes()
    im.save(sortie, "JPEG", **kwargs)
    return sortie.getvalue()
