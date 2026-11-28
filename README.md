# Vikos Turni — Gestione Ore Ristorante (Opzione A, Costo 0 €)

Web App / PWA mobile-first pensata per ristoranti (~10 dipendenti tra cucina e sala) con:
- **Dipendenti:** login personale, inserimento turni Pranzo/Cena (step 15 min, gestisce oltre mezzanotte), **blocco automatico dopo 24 ore** (imposto lato server su Supabase), riepilogo mensile di **ore e guadagno maturato**.
- **Capo (Admin):** riepilogo mensile a schermo di tutti i dipendenti (ore totali, paga oraria individuale, totale dovuto), dettaglio giornaliero con possibilità di modificare anche turni bloccati, aggiunta rapida nuovi camerieri tramite **codice invito**, e **archiviazione** ex-dipendenti senza perdere lo storico.

---

## 1. Provala subito in locale (Modalità Demo)

Finché `config.js` non ha le chiavi di Supabase, l'app si avvia in **Modalità Demo** con dati finti (Capo + Marco + Luca + Sofia + un ex-cameriere archiviato) così puoi provarla subito e mostrarla al capo!

Avvia un mini server locale nella cartella del progetto:
```bash
cd /home/marcalab/vikos-turni
python3 -m http.server 8080
```
Poi apri `http://localhost:8080` dal browser (o `http://<IP-DEL-TUO-PC>:8080` dal telefono collegato allo stesso Wi-Fi).

---

## 2. Metterla online a costo 0 € con Supabase (5 minuti)

### Passo A — Crea il database gratuito su Supabase
1. Vai su [supabase.com](https://supabase.com) e crea un nuovo progetto gratuito (scegli una regione europea, es. `eu-central-1`).
2. Nel menu laterale vai su **SQL Editor** → **New query**, incolla tutto il contenuto di `supabase/schema.sql` e clicca **Run**.
3. Vai su **Authentication → Providers → Email** e **disattiva "Confirm email"** (così i nuovi camerieri appena inseriscono il codice invito entrano subito senza dover confermare link via mail).

### Passo B — Crea l'account del Capo (Admin)
1. Su Supabase vai su **Authentication → Users → Add user → Create new user** e inserisci email e password del capo.
2. Copia lo **User UID** appena creato, poi esegui questa query nel **SQL Editor** (sostituendo i tuoi dati):
```sql
insert into public.profiles (id, full_name, email, role, department, hourly_rate, is_active)
values (
  'INCOLLA-QUI-USER-UID',
  'Titolare Vikos',
  'capo@tuoristorante.it',
  'admin',
  'altro',
  0,
  true
);
```

### Passo C — Collega l'app a Supabase
1. Su Supabase vai su **Project Settings → API** e copia:
   - **Project URL**
   - **anon public key**
2. Incollali dentro `config.js`:
```js
window.APP_CONFIG = {
  APP_NAME: "Vikos Turni",
  SUPABASE_URL: "https://tuoprogetto.supabase.co",
  SUPABASE_ANON_KEY: "eyJ..."
};
```
Appena salvi, la Modalità Demo sparisce automaticamente e l'app usa il vero database online!

### Passo D — Pubblica il sito gratis (accessibile da casa sul telefono)
Carica questa cartella su uno di questi servizi gratuiti (tutti danno HTTPS automatico, necessario per installare la PWA):
- **Netlify Drop:** trascina la cartella `vikos-turni` su [app.netlify.com/drop](https://app.netlify.com/drop) → in 10 secondi hai il link pronto!
- **Vercel** o **GitHub Pages:** altrettanto gratuiti.

---

## 3. E se in futuro passiamo all'Opzione B (backend proprio)?
Tutta la comunicazione con il database è isolata dentro `data-service.js`. Per passare a un server tuo (Node.js / Python / Java) su VPS basterà sostituire solo `data-service.js` senza toccare l'interfaccia!
