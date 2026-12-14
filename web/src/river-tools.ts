import { Service, signal, type TemplateRef } from '@angular/core';

/**
 * F-181-T35 (the mock's one row): the River's toolbar, which the Workshop page draws in its panel head while the River
 * shows ("Work across projects · Steps ▸ River", then Find a step, Zoom, Stack all, Now, + Queue). The River gives its
 * template; `hosted` is on while a panel head draws it, else the River draws it above itself.
 */
@Service()
export class RiverTools {
  readonly template = signal<TemplateRef<unknown> | null>(null);
  readonly hosted = signal(false);
}
