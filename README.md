# moj-ritam

## Regresní testy

Rychlé testy JavaScriptu a service workeru (Node.js 20+, bez instalace balíčků):

```sh
node --test tests/regressions.test.cjs
```

Doplňkové integrační testy ve skutečném Chromium (Python 3.10+, Playwright):

```sh
python -m pip install playwright
python -m playwright install chromium
python -m unittest discover -s tests -v
```

Případně nastav `CHROMIUM_PATH` na dostupný spustitelný soubor Chromium.
Testy používají výhradně syntetické záznamy, izolované testovací úložiště a lokální HTTP server.
Nikdy nepotřebují skutečné zálohy ani produkční data.

## Kompatibilita CSV exportu

Původní sloupce zůstávají ve stejném relativním pořadí. Před „Cviky navíc“
jsou přidané dva sloupce pro zaškrtnuté cviky: „Zanožování ve stoje“ a
„Stažení hýždí“. Za „Cviky navíc“ je nový sloupec „Stažení lopatek (historie)“:
ANO/NE pro dříve uložený příznak `scap`, jinak prázdná hodnota.
Historické výskyty `scap` mezi cviky navíc zůstávají ve sloupci „Cviky navíc“
pod původním názvem, včetně opakování. Původní uložené plány mohou obsahovat
historický identifikátor; aktivní plán ho nezobrazuje ani neumožňuje zaškrtnout.
JSON zálohy zachovávají historické identifikátory a stávající datový model.
Dvousloupcový CSV import kroků (`datum;kroky`) se nemění.
