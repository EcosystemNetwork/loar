#!/usr/bin/env python3
"""Greenwood Outlaws: build a seeded, randomized catalog of medieval 3D models.

Writes catalog.json: 100 unique items (gear for the BIBLE §5.5 equipment slots,
plus props for the Greenwood world), each with a Tripo text-to-3D prompt.
Same --seed gives the same catalog, so a batch can be resumed or reproduced.

  python3 scripts/greenwood-models/build_catalog.py --count 100 --seed 1066
Art direction: docs/universes/greenwood/BIBLE.md (stylized, warm, hand-painted).
"""
import argparse
import json
import random
from pathlib import Path

STYLE = (
    "stylized hand-painted medieval fantasy game asset, warm slightly comic tone, "
    "chunky readable silhouette, PBR materials, clean topology, single object, "
    "centered pivot, isolated, no ground plane, no text"
)
NEG = "character, person, hands, background scene, multiple objects, text, watermark, modern"

# Per-faction flavor. Gear in the game is taken back from the Sheriff, so most
# loot carries a faction look.
FACTIONS = {
    "outlaw": "patched, hand-made, wrapped in green cloth and twine, oak-leaf motif",
    "tithe-men": "crimson-lacquered, riveted iron, the Sheriff's black key emblem",
    "abbey": "gilded, ornate, carved saints and gold leaf, ostentatiously rich",
    "village": "humble, worn wood and rough iron, simple honest craftsmanship",
    "knight": "polished steel with engraved thorn vines, champion's quality",
}
CONDITION = ["pristine", "well-used", "battle-worn and chipped", "weathered and mossy", "freshly forged"]

# (category, slot or 'prop', base nouns, materials)
KINDS = [
    ("weapon", "main_hand", ["longbow", "shortbow", "crossbow", "arming sword", "falchion",
                             "quarterstaff", "flanged mace", "hand axe", "war hammer", "spear",
                             "halberd", "flail", "dagger", "sling", "morning star"],
     ["yew and horn", "ash wood and iron", "oak and bronze", "steel and leather grip"]),
    ("shield", "off_hand", ["round shield", "kite shield", "heater shield", "buckler",
                            "tower shield", "wicker targe"],
     ["oak planks with iron rim", "painted linden wood", "hide over wicker", "steel boss and leather"]),
    ("helmet", "head", ["kettle hat", "nasal helm", "great helm", "padded coif", "hooded cowl",
                        "bascinet", "leather cap", "mail coif"],
     ["iron", "boiled leather", "felted wool", "steel"]),
    ("torso", "torso", ["gambeson", "mail hauberk", "leather jerkin", "brigandine", "tabard",
                        "breastplate"],
     ["quilted linen", "riveted mail", "studded leather", "steel plates"]),
    ("arms", "arms", ["vambraces", "pauldrons", "archer's bracer", "couters"],
     ["leather", "iron", "steel", "bronze"]),
    ("hands", "hands", ["gauntlets", "archer's gloves", "fingerless gloves", "mail mittens"],
     ["leather", "steel", "wool", "mail"]),
    ("legs", "legs", ["greaves", "chausses", "hose with knee cops", "cuisses"],
     ["steel", "mail", "wool and leather", "iron"]),
    ("feet", "feet", ["turnshoes", "riding boots", "sabatons", "wrapped foot-cloths"],
     ["leather", "steel", "felt", "suede"]),
    ("back", "back", ["hooded cloak", "half-cape", "mantle"],
     ["wool", "fur-trimmed wool", "oiled canvas", "velvet"]),
    ("quiver", "quiver", ["back quiver full of arrows", "hip quiver", "bolt case"],
     ["leather", "birch bark", "tooled leather", "wicker"]),
    ("prop", "prop", ["treasure chest", "tax ledger on a lectern", "barrel of ale", "lantern",
                      "cauldron", "wooden cart", "coin sack", "hay bale", "archery target",
                      "weapon rack", "campfire with spit", "signpost", "well", "anvil",
                      "candle stand", "tent", "bedroll", "potion bottle", "loaf and cheese board",
                      "lute", "war horn", "hourglass", "bear trap", "stocks", "gibbet cage",
                      "market stall", "rowing boat", "bee skep", "gravestone", "mile stone"],
     ["oak", "iron-banded wood", "stone", "brass", "clay"]),
]
# Rough share of the catalog per category; props get the largest chunk.
WEIGHTS = {"weapon": 18, "shield": 7, "helmet": 8, "torso": 7, "arms": 4, "hands": 4,
           "legs": 4, "feet": 4, "back": 4, "quiver": 4, "prop": 36}
RARITY = [("common", 50), ("uncommon", 28), ("rare", 15), ("epic", 5), ("legendary", 2)]
RARITY_FLAVOR = {
    "common": "",
    "uncommon": "with small decorative details",
    "rare": "with fine engraving and coloured inlay",
    "epic": "with intricate gold filigree and a glowing amber gem",
    "legendary": "masterwork relic, gold and emerald, faint magical green glow",
}


def slug(s: str) -> str:
    return "".join(c if c.isalnum() else "-" for c in s.lower()).strip("-").replace("--", "-")


def build(count: int, seed: int):
    rng = random.Random(seed)
    kinds = {k[0]: k for k in KINDS}
    total = sum(WEIGHTS.values())
    quotas = {k: max(1, round(count * w / total)) for k, w in WEIGHTS.items()}
    # Fix rounding drift on the largest bucket.
    quotas["prop"] += count - sum(quotas.values())

    items, seen = [], set()
    for cat, quota in quotas.items():
        _, slot, nouns, mats = kinds[cat]
        made, guard = 0, 0
        while made < quota and guard < 5000:
            guard += 1
            noun = rng.choice(nouns)
            faction = rng.choice(list(FACTIONS))
            # Village gear is plain; knights and the abbey are never common.
            rarity = rng.choices([r for r, _ in RARITY], [w for _, w in RARITY])[0]
            if faction in ("knight", "abbey") and rarity == "common":
                rarity = "uncommon"
            key = (noun, faction)
            if key in seen and guard < 4000:
                continue
            seen.add(key)
            mat = rng.choice(mats)
            cond = rng.choice(CONDITION)
            desc = f"{cond} {noun} of {mat}, {FACTIONS[faction]}"
            if RARITY_FLAVOR[rarity]:
                desc += f", {RARITY_FLAVOR[rarity]}"
            idx = len(items) + 1
            items.append({
                "id": f"gw-{idx:03d}-{slug(noun)}",
                "name": f"{faction.title()} {noun.title()}",
                "category": cat,
                "slot": slot,
                "faction": faction,
                "rarity": rarity,
                "material": mat,
                "condition": cond,
                "prompt": f"{desc}. {STYLE}",
                "negative_prompt": NEG,
                "model_seed": rng.randrange(1, 2**31 - 1),
                "texture_seed": rng.randrange(1, 2**31 - 1),
            })
            made += 1
    rng.shuffle(items)
    return items


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--count", type=int, default=100)
    ap.add_argument("--seed", type=int, default=1066)
    ap.add_argument("--out", default=str(Path(__file__).parent / "catalog.json"))
    a = ap.parse_args()
    items = build(a.count, a.seed)
    Path(a.out).write_text(json.dumps({"seed": a.seed, "count": len(items), "items": items}, indent=2))
    by = {}
    for it in items:
        by[it["category"]] = by.get(it["category"], 0) + 1
    print(f"wrote {len(items)} items -> {a.out}")
    print(" ".join(f"{k}={v}" for k, v in sorted(by.items())))


if __name__ == "__main__":
    main()
