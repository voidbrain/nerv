# Three tries on the Coding page, and its rules (F-174-T90)

Each one stands alone; about 2, 3 and 3 minutes, on the Mac that runs NERV. [Italiano sotto](#italiano).

No test can do these: they need your sign-in with Claude, your yes in a window of macOS, or your installed app.

## A real Claude conversation

1. Open <http://127.0.0.1:4317/coding>, pick a project folder of yours and press **Terminal**.
2. Type `claude` and Enter. If it asks whether you trust the folder, answer it yourself.
3. Send `Answer with the word ok`. Expected: Claude answers "ok".
4. Type `/exit`. Expected: the shell is back.

If it stops, or names a daemon or a socket, copy that line in your answer.

## A terminal without the guard

1. On the same page, on the Mac itself, press **Without the guard…**, read what it says and press **Open without the
   guard**.
2. A window of macOS asks for Touch ID or your password. Compare its four digits with those on the page, and confirm only
   when they are the same. Expected: the terminal opens, and says that nothing is protected there.
3. Type `nerv --help`. Expected: the list of its commands, not a refusal.
4. Type `sudo -v`. Expected: it asks for your password and ends without an error. It changes nothing.
5. Type `claude agents`. Expected: Claude's agent view opens. Leave it, then close the window.

## A window of its own in the installed app

Only if NERV is installed as an app from the browser; otherwise answer "not installed".

1. Open the installed NERV app, then **Coding**, and open a **Terminal**.
2. Press the button **Own window** in the terminal's title. Say what comes: a window of the app, a window or a tab of the
   browser, or nothing.
3. If a window came: is it signed in, and does the same terminal go on in it? Press **Bring back**. Expected: the terminal
   is back in its place and still runs.

## The rules of these terminals

Read [web terminals](../decisions/web-terminals.md), section 2: what a terminal may reach, and what one without the guard
may. Say ok, what to change, or no.

## Answer

Reply with the name of the try and `ok`, or the number of the step and what you saw.

---

## Italiano

Ognuna sta da sola; circa 2, 3 e 3 minuti, sul Mac su cui gira NERV. Nessuna prova automatica può farle: serve il tuo
accesso a Claude, il tuo sì in una finestra di macOS, o la tua app installata.

### Una vera conversazione con Claude

1. Apri <http://127.0.0.1:4317/coding>, scegli una tua cartella di progetto e premi **Terminale**.
2. Scrivi `claude` e Invio. Se chiede se ti fidi della cartella, rispondi tu.
3. Manda `Rispondi con la parola ok`. Risultato: Claude risponde "ok".
4. Scrivi `/exit`. Risultato: torna la shell.

Se si ferma, o nomina un daemon o un socket, copia quella riga nella risposta.

### Un terminale senza protezione

1. Nella stessa pagina, sul Mac stesso, premi **Senza protezione…**, leggi che cosa dice e premi **Apri senza
   protezione**.
2. Una finestra di macOS chiede Touch ID o la password. Confronta le sue quattro cifre con quelle della pagina e conferma
   solo se sono uguali. Risultato: il terminale si apre e dice che lì niente è protetto.
3. Scrivi `nerv --help`. Risultato: l'elenco dei comandi, non un rifiuto.
4. Scrivi `sudo -v`. Risultato: chiede la password e finisce senza errore. Non cambia niente.
5. Scrivi `claude agents`. Risultato: si apre la vista agenti di Claude. Esci e chiudi la finestra.

### Una finestra a parte nell'app installata

Solo se NERV è installato come app dal browser; altrimenti rispondi "non installata".

1. Apri l'app NERV installata, poi **Coding**, e apri un **Terminale**.
2. Premi **Finestra a parte** nel titolo del terminale. Scrivi che cosa arriva: una finestra dell'app, una finestra o una
   scheda del browser, o niente.
3. Se arriva una finestra: è già collegata, e lo stesso terminale continua lì? Premi **Riportala qui**. Risultato: il
   terminale torna al suo posto e gira ancora.

### Le regole di questi terminali

Leggi [web terminals](../decisions/web-terminals.md), sezione 2: che cosa può toccare un terminale, e che cosa uno senza
protezione. Rispondi ok, che cosa cambiare, o no.

### Risposta

Rispondi con il nome della prova e `ok`, oppure il numero del punto e che cosa hai visto.
