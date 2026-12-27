# The queues on the desk panel (F-011-T19)

About 15 minutes, at the Mosaico and the Mac that runs NERV. [Italiano sotto](#italiano).

**Before you start, an agent has done this:** #2892 is in the running NERV, and the Mosaico has the program of
nerv-mosaico `e67a1d3` or later. With an older program each order is refused.

Choose a queue where stopping the job that runs now does no harm. Below it is queue 1, `Q-01`.

## 1. Pair the panel with the right to order

Skip this if the queue's page (step 2) already offers Pause and Stop.

1. In Terminal: `nerv pair --panel Mosaico --queues --resume`. It prints one line that starts with `nerv1:`. The line is
   good once, for two minutes. Do not send it to anybody.
2. On the Mac open the Mosaico's page (its address is in the Mosaico's pull-down menu), type the six digits that the
   Mosaico shows, and paste the line.

Expected: the Mosaico shows NERV's numbers again within half a minute.

## 2. See the queues

On the Mosaico's first page tap the queues, tap once more for the list, then tap queue 1. Open Coding in the dashboard
beside it.

Expected: the same queues in the same state as on the Coding page. Queue 1 offers **Stop** on the left and **Pause** on
the right.

## 3. Pause, resume, stop

Hold each word until its bar is full (about a second). A short tap must do nothing.

| Hold | Expected on the Mosaico, and on the Coding page within half a minute |
| --- | --- |
| Pause | "Done", then "pausing" while the job ends, or "paused" |
| Resume | "Done", then "running" or "waiting". The inbox has one new line: `Q-01 was resumed from the panel "Mosaico".` |
| Stop | "Done", then "stopping" or "stopped"; the job that ran has ended |
| Resume | as above, with a second line in the inbox |

After each order the buttons come back once the Mosaico has read the queues again.

## 4. A change on the Mac meanwhile

1. On the Mosaico open queue 1 and wait until Pause is offered.
2. On the Coding page pause queue 1, and at once hold **Stop** on the Mosaico.

Expected: the Mosaico says "Refused" and that the queue changed; queue 1 stays paused, as you set it on the Mac. If the
Mosaico had already read the change, it shows "paused" instead and the finger's hold ends: that is right too. Then
resume queue 1.

## 5. A panel without the right

1. In Terminal: `nerv pair --panel Mosaico`, and pair as in step 1.
2. Open the queues' page on the Mosaico and tap it.

Expected: only how many queues run, wait and are stopped. No list opens, and there is no Pause, Stop or Resume. Then pair
again as in step 1.

## Answer

Reply `ok`, or the number of the step and what you saw.

---

## Italiano

Circa 15 minuti, davanti al Mosaico e al Mac su cui gira NERV.

**Prima, un agente ha già fatto questo:** #2892 è nel NERV in funzione, e il Mosaico ha il programma di nerv-mosaico
`e67a1d3` o più recente. Con un programma più vecchio ogni ordine viene rifiutato.

Scegli una coda in cui fermare il lavoro in corso non fa danni. Qui sotto è la coda 1, `Q-01`.

### 1. Collega il pannello con il permesso di comandare

Salta questo punto se la pagina della coda (punto 2) offre già Pausa e Ferma.

1. Nel Terminale: `nerv pair --panel Mosaico --queues --resume`. Stampa una riga che comincia con `nerv1:`. Vale una
   volta sola, per due minuti. Non mandarla a nessuno.
2. Sul Mac apri la pagina del Mosaico (l'indirizzo è nel suo menu a tendina), scrivi le sei cifre che il Mosaico mostra
   e incolla la riga.

Risultato: entro mezzo minuto il Mosaico mostra di nuovo i numeri di NERV.

### 2. Guarda le code

Sulla prima pagina del Mosaico tocca le code, tocca ancora per l'elenco, poi tocca la coda 1. Accanto apri la pagina
Coding nella dashboard.

Risultato: le stesse code nello stesso stato della pagina Coding. La coda 1 offre **Ferma** a sinistra e **Pausa** a
destra.

### 3. Pausa, riprendi, ferma

Tieni premuta ogni parola finché la barra è piena (circa un secondo). Un tocco breve non deve fare niente.

| Tieni premuto | Risultato sul Mosaico, ed entro mezzo minuto nella pagina Coding |
| --- | --- |
| Pausa | "Fatto", poi "va in pausa" finché il lavoro finisce, oppure "in pausa" |
| Riprendi | "Fatto", poi "in corso" o "in attesa". Nella posta c'è una riga nuova: `Q-01 è stata ripresa dal pannello "Mosaico".` |
| Ferma | "Fatto", poi "si ferma" o "fermata"; il lavoro in corso è finito |
| Riprendi | come sopra, con una seconda riga nella posta |

Dopo ogni ordine i pulsanti tornano quando il Mosaico ha riletto le code.

### 4. Un cambio fatto intanto sul Mac

1. Sul Mosaico apri la coda 1 e aspetta che offra Pausa.
2. Nella pagina Coding metti in pausa la coda 1, e subito tieni premuto **Ferma** sul Mosaico.

Risultato: il Mosaico dice "Rifiutato" e che la coda è cambiata; la coda 1 resta in pausa, come l'hai messa sul Mac. Se
il Mosaico aveva già letto il cambio, mostra "in pausa" e la pressione non conta: va bene anche così. Poi riprendi la
coda 1.

### 5. Un pannello senza permesso

1. Nel Terminale: `nerv pair --panel Mosaico`, e collega come al punto 1.
2. Sul Mosaico apri la pagina delle code e toccala.

Risultato: solo quante code sono in corso, in attesa e ferme. Non si apre nessun elenco e non ci sono Pausa, Ferma o
Riprendi. Poi ricollega come al punto 1.

### Risposta

Rispondi `ok`, oppure il numero del punto e che cosa hai visto.
