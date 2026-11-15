// Zod compiles fast object parsers with `new Function` unless it runs "jitless", and probes for
// that ability when a schema is created. The CSP forbids eval (ARCHITECTURE §9), so the probe
// is logged as a violation. main.tsx imports this module first, before any shared schema.

import { z } from 'zod';

z.config({ jitless: true });
