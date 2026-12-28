# A database password in the real Keychain (F-174-T97)

About 3 minutes, on the Mac that runs NERV. [Italiano sotto](#italiano).

The tests use a stand-in for the Keychain, so nobody has yet seen NERV save a password in the real one. Use only the
invented values below: nothing connects to that address.

1. Open <http://127.0.0.1:4317/coding>, press **Database**, then open **Saved connections**.
2. Type the name `prova`, the address `postgres://prova@127.0.0.1/prova` and any invented password. Press **Save**.
   Expected: "Saved." and `prova` in the list. NERV says so only after it has read the password back.
3. Open Keychain Access and search for `nerv-db`. Expected: one entry, with the account `prova`.
4. In NERV press **Remove** beside `prova`. Expected: "Removed, with its password.", and the entry is gone in Keychain
   Access.

## Answer

Reply `ok`, or the number of the step and what you saw. If macOS asked a question of its own, say which.

---

## Italiano

Circa 3 minuti, sul Mac su cui gira NERV.

Le prove automatiche usano un sostituto del Portachiavi, quindi nessuno ha ancora visto NERV salvare una password in
quello vero. Usa solo i valori inventati qui sotto: niente si collega a quell'indirizzo.

1. Apri <http://127.0.0.1:4317/coding>, premi **Database**, poi apri **Connessioni salvate**.
2. Scrivi il nome `prova`, l'indirizzo `postgres://prova@127.0.0.1/prova` e una password inventata. Premi **Salva**.
   Risultato: "Salvata." e `prova` nell'elenco. NERV lo dice solo dopo aver riletto la password.
3. Apri Accesso Portachiavi e cerca `nerv-db`. Risultato: una voce, con l'account `prova`.
4. In NERV premi **Rimuovi** accanto a `prova`. Risultato: "Rimossa, con la sua password.", e la voce non c'è più in
   Accesso Portachiavi.

### Risposta

Rispondi `ok`, oppure il numero del punto e che cosa hai visto. Se macOS ha fatto una domanda sua, scrivi quale.
