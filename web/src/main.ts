import { bootstrapApplication } from '@angular/platform-browser';
import { App, appConfig } from './app.ts';
import { reportOpenedPushes } from './push-opened.ts';
import { pairHandOver, takePairFragment } from './pair-fragment.ts';
import { takeLoginCode } from './session.ts';

void reportOpenedPushes(window);

// A scanned pairing QR lands here with #pair=…: the page shows the code, and the address no longer holds it.
pairHandOver.value = takePairFragment(window);

// `nerv open` lands here with #code=…: drop it from the address and history before the router reads it.
bootstrapApplication(App, appConfig(takeLoginCode(window))).catch(console.error);
