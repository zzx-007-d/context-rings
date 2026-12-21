# Prova del pulsante Master prompt

Confronta diverse impostazioni della chiamata a Sonnet fatta dal pulsante (effort, ragionamento acceso o spento) oppure due versioni delle istruzioni. Va rifatta ogni volta che cambia il prompt di sistema (`MASTER_SYSTEM` in `hooks/register.tsx`), il modello o la chiamata. Il prompt di sistema, il modello, `maxTokens` e i limiti della conversazione la prova li legge direttamente da `hooks/register.tsx`. Il modo in cui la conversazione e la bozza vengono composte è invece copiato nello script: se in `hooks/register.tsx` cambia, la prova si ferma con un errore che indica le righe da aggiornare.

## Rifarla

```powershell
node eval/master-eval.mjs all <nome-giro>
```

Il risultato va in `eval/data/runs/<nome-giro>/report.md`. I passi si possono anche lanciare uno alla volta: `rewrite`, `check`, `judge`, `report`. Per esempio, dopo aver cambiato solo il giudice si rifanno `judge` e `report` sulle stesse riscritture.

Per un giro di prova piccolo, con un'altra configurazione e solo alcune bozze:

```powershell
$env:EVAL_CONFIG='eval/data/trial-config.json'; $env:EVAL_ONLY='d01,d12'; node eval/master-eval.mjs all prova
```

Dopo aver cambiato le istruzioni e prima di salvarle in un commit, questo le confronta con quelle dell'ultimo commit:

```powershell
$env:EVAL_CONFIG='eval/config-prompt.json'; node eval/master-eval.mjs all <nome-giro>
```

Un braccio con `"rev"` usa le istruzioni di quel commit; senza, quelle dei file come sono adesso.

Lo script divide le richieste in più file, perché il mod di prova ne può leggere al massimo 4 MB per volta: bracci e bozze non hanno quindi un limite. Le chiamate però crescono in fretta: con i cinque bracci di `eval/config.json` e tutte le bozze sono 705 riscritture, più altrettanti controlli e confronti. Per spendere meno si scelgono meno bozze con `EVAL_ONLY`.

## Come funziona

- **Bozze** (`eval/data/drafts.json`): 47 bozze. Le prime 24 sono messaggi veri presi dalle conversazioni salvate. Coprono 8 tipi di richiesta (3 bozze per tipo), diversi gradi di precisione, conversazioni brevi e lunghe (14 contengono "esche": controlli o percorsi che la riscrittura non deve trasformare in compiti), italiano e inglese, righe singole e testi lunghi. Ognuna ha 2-4 domande sì/no scritte apposta. Le altre 18, aggiunte il 18 dicembre 2026, sono 12 bozze che chiedono ambizione (d25-d30 usate per mettere a punto le istruzioni, d37-d42 solo per verificarle), 2 trappole (d31, d32: la parola c'è ma non deve far aggiungere niente), 3 risposte brevi e una richiesta nuova scritta in poche parole. Le ultime 5 (d43-d47), inventate il 19 dicembre 2026, controllano che una domanda resti una domanda e che una funzione nuova non porti con sé una libreria. Nelle bozze ambiziose la richiesta è quasi sempre vera, la parola "ambizioso" è stata aggiunta. Note sulla scelta e sui buchi in `eval/data/drafts-notes.md`.
- **Bracci e confronti** (`eval/config.json`): ogni braccio è un effort con il ragionamento acceso o spento; i confronti dicono quali coppie di bracci giudicare. Il giudice è un altro modello (Opus), non Sonnet.
- **Chiamate**: passano tutte dal mod di prova in `eval/mod`, che fa la stessa chiamata `$.model.complete` del pulsante. Lo script lo carica con `claude -p --plugin-dir eval/mod "/master-eval <jobs> <out>"`.
- **Controlli**:
  1. *Uno script senza modello*: al massimo 60 parole aggiunte (120 se la bozza chiede ambizione) e 250 in tutto, percorsi, codice e citazioni della bozza conservati, nessun preambolo, al massimo 2 segnaposti, stessa lingua.
  2. *Il giudice risponde alle domande sì/no della bozza* e dice se la riscrittura è meglio, pari o peggio della bozza così com'è.
  3. *Il giudice confronta due riscritture della stessa bozza*: chiede con quale l'agente farebbe quello che la persona voleva. Il metro è diverso dalle regole date a Sonnet, e l'ordine A/B è bilanciato.
- **Decisione**: si passa al braccio più caro solo se vince i confronti con il limite basso dell'intervallo al 95% sopra il 50%, se non sbaglia più domande sì/no, se non ha più chiamate fallite e se il 90° percentile del tempo, chiamate fallite comprese, resta sotto i 10 secondi. Gli intervalli si calcolano ricampionando le bozze intere.

## Rifare le bozze

`node eval/extract.mjs` rilegge le conversazioni salvate in `~/.claude/projects` e scrive `eval/data/pool.json`. Le bozze sono state scelte da lì una volta sola. Sceglierne di nuove cambia la prova, quindi i giri fatti prima non sono più confrontabili.

`eval/data/` contiene messaggi privati ed è esclusa da git (`.gitignore`).
