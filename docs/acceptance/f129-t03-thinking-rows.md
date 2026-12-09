# F-129-T03 — A live sortie's model thinking rows (owner check)

Owner procedure, on the base (NERV-01), after the lifecycle update installs F-129-T02. It reads live sorties, which only the owner's service and token reach. Read-only: send no chat message.

1. Open http://127.0.0.1:4317/dashboard/ on NERV-01, or run:

   ```bash
   curl -s -H "authorization: Bearer $(cat ~/.nerv/token)" 'http://127.0.0.1:4317/api/sorties?limit=20'
   ```

2. Open the newest sortie whose plan shows a "Consultant thinking" row.

Expected: rows "Consultant thinking · <model> · N s" and "Misato thinking · <model> · N s" among the EVA rows, their seconds adding up to about the sortie's duration.

Paste in chat the sortie id and the rows (no message text). Record the result in [F-129](../work/records/F-129.md).
