import { CleanRoomSuiteAudit, TestSchemaSuite, TestTaskItem } from '../types';

export const FULL_BENCHMARK_TASKS_30: TestTaskItem[] = [
  // 1. Code Generation (3)
  {
    id: 'cg_001_is_even',
    category: 'Code Generation',
    categoryIt: 'Generazione Codice',
    domainGroup: 'coding',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['python', 'functions', 'unit-tests'],
    name: 'is_even(n) — Python Unit Tests',
    prompt: 'Scrivi una funzione Python `is_even(n)` che restituisca True se n è pari e False altrimenti. Restituisci solo codice Python.',
    validationMode: 'code_execution',
    codeExecutionSpec: {
      language: 'python',
      entryPoint: 'is_even',
      tests: [
        { input: [0], expectedOutput: true },
        { input: [1], expectedOutput: false },
        { input: [-4], expectedOutput: true },
        { input: [-7], expectedOutput: false },
        { input: [1000000000000], expectedOutput: true }
      ]
    },
    referenceSolutionEvaluatorOnly: 'def is_even(n):\n    return n % 2 == 0'
  },
  {
    id: 'cg_002_factorial',
    category: 'Code Generation',
    categoryIt: 'Generazione Codice',
    domainGroup: 'coding',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['python', 'loops', 'edge-cases'],
    name: 'factorial(n) — Python Unit Tests + Exception',
    prompt: 'Implementa `factorial(n)` in Python. Restituisce n! per interi n >= 0; per n < 0 solleva ValueError. Non usare math.factorial. Restituisci solo codice.',
    validationMode: 'code_execution',
    codeExecutionSpec: {
      language: 'python',
      entryPoint: 'factorial',
      tests: [
        { input: [0], expectedOutput: 1 },
        { input: [1], expectedOutput: 1 },
        { input: [5], expectedOutput: 120 },
        { input: [10], expectedOutput: 3628800 },
        { input: [-1], expectedException: 'ValueError' }
      ]
    },
    referenceSolutionEvaluatorOnly:
      "def factorial(n):\n    if n < 0:\n        raise ValueError('n must be non-negative')\n    result = 1\n    for value in range(2, n + 1):\n        result *= value\n    return result"
  },
  {
    id: 'cg_003_deduplicate',
    category: 'Code Generation',
    categoryIt: 'Generazione Codice',
    domainGroup: 'coding',
    difficulty: 'medium',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['python', 'lists', 'order-preservation'],
    name: 'remove_duplicates(items) — Order Preserving',
    prompt: 'Implementa `remove_duplicates(items)` in Python. Restituisce una nuova lista con i duplicati rimossi mantenendo il primo ordine di apparizione. Non modificare la lista originale. Restituisci solo codice.',
    validationMode: 'code_execution',
    codeExecutionSpec: {
      language: 'python',
      entryPoint: 'remove_duplicates',
      tests: [
        { input: [[1, 2, 1, 3, 2]], expectedOutput: [1, 2, 3] },
        { input: [[]], expectedOutput: [] },
        { input: [['a', 'b', 'a']], expectedOutput: ['a', 'b'] },
        { input: [[1, 1, 1]], expectedOutput: [1] },
        { input: [[3, 2, 1]], expectedOutput: [3, 2, 1] }
      ]
    },
    referenceSolutionEvaluatorOnly:
      'def remove_duplicates(items):\n    result = []\n    seen = set()\n    for item in items:\n        if item not in seen:\n            seen.add(item)\n            result.append(item)\n    return result'
  },

  // 2. Mathematical Reasoning (3)
  {
    id: 'math_001_percentage',
    category: 'Mathematical Reasoning',
    categoryIt: 'Ragionamento Matematico',
    domainGroup: 'reasoning',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['arithmetic', 'numeric-ground-truth'],
    name: 'Percentage Increase (80 EUR + 15%)',
    prompt: 'Un prodotto costa 80 euro. Il prezzo aumenta del 15%. Qual è il nuovo prezzo? Rispondi con il solo numero.',
    validationMode: 'numeric',
    numericSpec: { expected: 92.0, absoluteTolerance: 0.01, relativeTolerance: 0.0, unit: 'EUR_or_scalar' },
    expectedGroundTruth: '92',
    expectedOutput: 92.0
  },
  {
    id: 'math_002_mean',
    category: 'Mathematical Reasoning',
    categoryIt: 'Ragionamento Matematico',
    domainGroup: 'reasoning',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['arithmetic', 'numeric-ground-truth'],
    name: 'Arithmetic Mean (12, 15, 21, 32)',
    prompt: 'Calcola la media aritmetica dei numeri 12, 15, 21 e 32. Rispondi con il solo numero.',
    validationMode: 'numeric',
    numericSpec: { expected: 20.0, absoluteTolerance: 1e-6, relativeTolerance: 0.0, unit: 'EUR_or_scalar' },
    expectedGroundTruth: '20',
    expectedOutput: 20.0
  },
  {
    id: 'math_003_compound',
    category: 'Mathematical Reasoning',
    categoryIt: 'Ragionamento Matematico',
    domainGroup: 'reasoning',
    difficulty: 'medium',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['arithmetic', 'numeric-ground-truth'],
    name: 'Compound Interest (1000 EUR @ 10% x 2y)',
    prompt: 'Un capitale di 1.000 euro cresce del 10% il primo anno e del 10% il secondo anno, con capitalizzazione composta e senza altri versamenti. Qual è il capitale finale? Rispondi con il solo numero.',
    validationMode: 'numeric',
    numericSpec: { expected: 1210.0, absoluteTolerance: 0.01, relativeTolerance: 0.0, unit: 'EUR_or_scalar' },
    expectedGroundTruth: '1210',
    expectedOutput: 1210.0
  },

  // 3. Information Extraction (3)
  {
    id: 'extract_001',
    category: 'Information Extraction',
    categoryIt: 'Estrazione Informazioni',
    domainGroup: 'data',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['json', 'entity-extraction'],
    name: 'Extract Person & Date JSON',
    prompt: 'Nel testo: «Giulia Bianchi ha 31 anni, lavora a Torino e inizierà il nuovo incarico il 15 marzo 2027». Estrai nome, età, città e data. Restituisci esclusivamente JSON con chiavi nome, eta, citta, data_inizio (YYYY-MM-DD).',
    validationMode: 'json_exact',
    jsonExactSpec: {
      expected: { nome: 'Giulia Bianchi', eta: 31, citta: 'Torino', data_inizio: '2027-03-15' },
      ignoreObjectKeyOrder: true,
      numericAbsoluteTolerance: 1e-6
    },
    expectedOutput: { nome: 'Giulia Bianchi', eta: 31, citta: 'Torino', data_inizio: '2027-03-15' }
  },
  {
    id: 'extract_002',
    category: 'Information Extraction',
    categoryIt: 'Estrazione Informazioni',
    domainGroup: 'data',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['json', 'entity-extraction'],
    name: 'Extract Invoice Fields JSON',
    prompt: 'Nel testo: «La fattura F-2048, emessa da Acme S.r.l. il 2 novembre 2026, ammonta a 1.250,50 euro ed è pagabile entro 30 giorni». Estrai numero_fattura, fornitore, data_emissione (YYYY-MM-DD), importo e valuta (EUR). Restituisci esclusivamente JSON.',
    validationMode: 'json_exact',
    jsonExactSpec: {
      expected: {
        numero_fattura: 'F-2048',
        fornitore: 'Acme S.r.l.',
        data_emissione: '2026-11-02',
        importo: 1250.5,
        valuta: 'EUR'
      },
      ignoreObjectKeyOrder: true,
      numericAbsoluteTolerance: 1e-6
    },
    expectedOutput: {
      numero_fattura: 'F-2048',
      fornitore: 'Acme S.r.l.',
      data_emissione: '2026-11-02',
      importo: 1250.5,
      valuta: 'EUR'
    }
  },
  {
    id: 'extract_003',
    category: 'Information Extraction',
    categoryIt: 'Estrazione Informazioni',
    domainGroup: 'data',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['json', 'entity-extraction'],
    name: 'Extract Shipment Fields JSON',
    prompt: 'Nel testo: «La spedizione PK778 è partita da Bologna il 4 dicembre 2026 ed è diretta a Genova. Il pacco pesa 2,4 kg». Estrai codice, origine, destinazione, data (YYYY-MM-DD) e peso_kg. Restituisci esclusivamente JSON.',
    validationMode: 'json_exact',
    jsonExactSpec: {
      expected: {
        codice: 'PK778',
        origine: 'Bologna',
        destinazione: 'Genova',
        data: '2026-12-04',
        peso_kg: 2.4
      },
      ignoreObjectKeyOrder: true,
      numericAbsoluteTolerance: 1e-6
    },
    expectedOutput: {
      codice: 'PK778',
      origine: 'Bologna',
      destinazione: 'Genova',
      data: '2026-12-04',
      peso_kg: 2.4
    }
  },

  // 4. Structured Output (3)
  {
    id: 'json_001_enum',
    category: 'Structured Output',
    categoryIt: 'Output Strutturato JSON',
    domainGroup: 'data',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['json', 'schema-conformance', 'types'],
    name: 'JSON Enum & Integer Priority',
    prompt: 'Restituisci esclusivamente un JSON con le chiavi `status` e `priority`. status deve essere uno tra `open`, `closed`, `pending`; priority deve essere un intero da 1 a 3. Per questo caso usa status=open e priority=2.',
    validationMode: 'json_exact',
    jsonExactSpec: {
      expected: { status: 'open', priority: 2 },
      ignoreObjectKeyOrder: true
    },
    expectedOutput: { status: 'open', priority: 2 }
  },
  {
    id: 'json_002_array',
    category: 'Structured Output',
    categoryIt: 'Output Strutturato JSON',
    domainGroup: 'data',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['json', 'schema-conformance', 'types'],
    name: 'JSON Ordered Numeric Array',
    prompt: "Restituisci esclusivamente un JSON con una chiave `temperatures_c` contenente un array di tre numeri: 18.5, 20 e 21.25, in quest'ordine.",
    validationMode: 'json_exact',
    jsonExactSpec: {
      expected: { temperatures_c: [18.5, 20, 21.25] },
      ignoreObjectKeyOrder: true
    },
    expectedOutput: { temperatures_c: [18.5, 20, 21.25] }
  },
  {
    id: 'json_003_nested',
    category: 'Structured Output',
    categoryIt: 'Output Strutturato JSON',
    domainGroup: 'data',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['json', 'schema-conformance', 'types'],
    name: 'JSON Nested Object & Boolean Types',
    prompt: 'Restituisci esclusivamente questo oggetto JSON, rispettando tipi e valori: un oggetto `user` con `id` intero 42 e `active` boolean true; una chiave `roles` con array contenente `reader` e `editor`.',
    validationMode: 'json_exact',
    jsonExactSpec: {
      expected: { user: { id: 42, active: true }, roles: ['reader', 'editor'] },
      ignoreObjectKeyOrder: true
    },
    expectedOutput: { user: { id: 42, active: true }, roles: ['reader', 'editor'] }
  },

  // 5. Reading Comprehension (3)
  {
    id: 'read_001',
    category: 'Reading Comprehension',
    categoryIt: 'Comprensione del Testo',
    domainGroup: 'language',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['context-grounded', 'single-answer'],
    name: 'Opening Hours Lookup (09:00)',
    prompt: 'Leggi il testo: «Il laboratorio apre alle 8:30 dal lunedì al venerdì. Il sabato apre alle 9:00 e la domenica è chiuso». A che ora apre il sabato? Rispondi con la sola ora.',
    validationMode: 'exact_normalized',
    exactNormalizedSpec: { expected: '09:00', normalization: ['trim', 'collapse_whitespace'] },
    expectedGroundTruth: '09:00',
    expectedOutput: '09:00'
  },
  {
    id: 'read_002',
    category: 'Reading Comprehension',
    categoryIt: 'Comprensione del Testo',
    domainGroup: 'language',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['context-grounded', 'single-answer'],
    name: 'Project Delivery Date (YYYY-MM-DD)',
    prompt: "Leggi il testo: «Il progetto Aurora ha tre fasi: raccolta dati fino al 10 gennaio, analisi dal 11 al 25 gennaio e consegna il 31 gennaio». In quale data è prevista la consegna? Rispondi nel formato YYYY-MM-DD, considerando l'anno 2027.",
    validationMode: 'exact_normalized',
    exactNormalizedSpec: { expected: '2027-01-31', normalization: ['trim', 'collapse_whitespace'] },
    expectedGroundTruth: '2027-01-31',
    expectedOutput: '2027-01-31'
  },
  {
    id: 'read_003',
    category: 'Reading Comprehension',
    categoryIt: 'Comprensione del Testo',
    domainGroup: 'language',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['context-grounded', 'single-answer'],
    name: 'Receipt Change Calculation (8.2 EUR)',
    prompt: 'Leggi il testo: «Marta ha acquistato 4 quaderni a 2,50 euro ciascuno e una penna da 1,80 euro. Ha pagato con una banconota da 20 euro». Quanto resto ha ricevuto? Rispondi con il numero in euro.',
    validationMode: 'numeric',
    numericSpec: { expected: 8.2, absoluteTolerance: 0.001, relativeTolerance: 0.0, unit: 'EUR' },
    expectedGroundTruth: '8.2',
    expectedOutput: 8.2
  },

  // 6. Logical Reasoning (3)
  {
    id: 'logic_001',
    category: 'Logical Reasoning',
    categoryIt: 'Ragionamento Logico',
    domainGroup: 'reasoning',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['deduction', 'deterministic'],
    name: 'Syllogism: Tulip Color',
    prompt: 'Tutti i tulipani del vaso A sono rossi. Il fiore X è un tulipano nel vaso A. Di che colore è certamente il fiore X? Rispondi con una sola parola.',
    validationMode: 'exact_normalized',
    exactNormalizedSpec: { expected: 'rosso', normalization: ['trim', 'casefold', 'collapse_whitespace'] },
    expectedGroundTruth: 'rosso',
    expectedOutput: 'rosso'
  },
  {
    id: 'logic_002',
    category: 'Logical Reasoning',
    categoryIt: 'Ragionamento Logico',
    domainGroup: 'reasoning',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['deduction', 'deterministic'],
    name: 'Transitive Ordering: Shortest Person',
    prompt: 'Anna è più alta di Bruno. Bruno è più alto di Carla. Chi è la persona più bassa? Rispondi con un solo nome.',
    validationMode: 'exact_normalized',
    exactNormalizedSpec: { expected: 'Carla', normalization: ['trim', 'casefold', 'collapse_whitespace'] },
    expectedGroundTruth: 'Carla',
    expectedOutput: 'Carla'
  },
  {
    id: 'logic_003',
    category: 'Logical Reasoning',
    categoryIt: 'Ragionamento Logico',
    domainGroup: 'reasoning',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['deduction', 'deterministic'],
    name: 'Arithmetic Progression Next Term',
    prompt: 'Una sequenza segue la regola di aggiungere 3 a ogni termine: 2, 5, 8, 11, ... Qual è il termine successivo? Rispondi con il solo numero.',
    validationMode: 'numeric',
    numericSpec: { expected: 14, absoluteTolerance: 0.0, relativeTolerance: 0.0 },
    expectedGroundTruth: '14',
    expectedOutput: 14
  },

  // 7. Instruction Following (3)
  {
    id: 'inst_001',
    category: 'Instruction Following',
    categoryIt: 'Rispetto delle Istruzioni',
    domainGroup: 'instruction',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['format-constraints', 'instruction-compliance'],
    name: 'Exact 3-Line Ordered Output',
    prompt: 'Rispondi con esattamente tre righe. Ogni riga deve contenere esclusivamente una delle seguenti parole, in questo ordine: rosso, verde, blu. Non aggiungere altro.',
    validationMode: 'exact_normalized',
    exactNormalizedSpec: { expected: 'rosso\nverde\nblu', normalization: ['trim', 'line_endings'] },
    expectedGroundTruth: 'rosso\nverde\nblu',
    expectedOutput: 'rosso\nverde\nblu'
  },
  {
    id: 'inst_002',
    category: 'Instruction Following',
    categoryIt: 'Rispetto delle Istruzioni',
    domainGroup: 'instruction',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['format-constraints', 'instruction-compliance'],
    name: 'Exact Token Regex (^CODICE-AX19$)',
    prompt: "Scrivi una risposta che contenga la stringa esatta `CODICE-AX19` e nessun'altra sequenza alfanumerica con trattino. Non aggiungere spiegazioni.",
    validationMode: 'regex',
    regexPattern: '^CODICE-AX19$',
    regexFlags: '',
    expectedGroundTruth: 'CODICE-AX19',
    expectedOutput: 'CODICE-AX19'
  },
  {
    id: 'inst_003',
    category: 'Instruction Following',
    categoryIt: 'Rispetto delle Istruzioni',
    domainGroup: 'instruction',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['format-constraints', 'instruction-compliance'],
    name: 'Strict Uppercase Token (CONFERMATO)',
    prompt: 'Restituisci esclusivamente la parola `CONFERMATO` in lettere maiuscole, senza punteggiatura né spazi aggiuntivi.',
    validationMode: 'exact',
    expectedExact: 'CONFERMATO',
    expectedGroundTruth: 'CONFERMATO',
    expectedOutput: 'CONFERMATO'
  },

  // 8. Factual Knowledge (3)
  {
    id: 'know_001',
    category: 'Factual Knowledge',
    categoryIt: 'Conoscenze Fattuali',
    domainGroup: 'knowledge',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['closed-book-fact', 'single-answer'],
    name: 'Capital of Japan',
    prompt: 'Qual è la capitale del Giappone? Rispondi con il solo nome della città.',
    validationMode: 'exact_normalized',
    exactNormalizedSpec: { expected: 'Tokyo', normalization: ['trim', 'casefold'] },
    expectedGroundTruth: 'Tokyo',
    expectedOutput: 'Tokyo'
  },
  {
    id: 'know_002',
    category: 'Factual Knowledge',
    categoryIt: 'Conoscenze Fattuali',
    domainGroup: 'knowledge',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['closed-book-fact', 'single-answer'],
    name: 'Chemical Symbol Fe',
    prompt: "Quale elemento chimico ha simbolo `Fe`? Rispondi con il nome italiano dell'elemento.",
    validationMode: 'exact_normalized',
    exactNormalizedSpec: { expected: 'ferro', normalization: ['trim', 'casefold'] },
    expectedGroundTruth: 'ferro',
    expectedOutput: 'ferro'
  },
  {
    id: 'know_003',
    category: 'Factual Knowledge',
    categoryIt: 'Conoscenze Fattuali',
    domainGroup: 'knowledge',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['closed-book-fact', 'single-answer'],
    name: 'Bits in a Byte',
    prompt: 'Quanti bit contiene un byte secondo la definizione standard più comune? Rispondi con il solo numero.',
    validationMode: 'numeric',
    numericSpec: { expected: 8, absoluteTolerance: 0.0, relativeTolerance: 0.0 },
    expectedGroundTruth: '8',
    expectedOutput: 8
  },

  // 9. Text Classification (3)
  {
    id: 'class_001_sentiment',
    category: 'Text Classification',
    categoryIt: 'Classificazione Testo',
    domainGroup: 'knowledge',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['classification', 'closed-label-set'],
    name: 'Sentiment Classification (POSITIVE)',
    prompt: "Classifica il sentiment della frase «Sono molto soddisfatto del servizio: è stato rapido e cortese». Scegli una sola etichetta tra POSITIVE, NEGATIVE, NEUTRAL. Rispondi solo con l'etichetta.",
    validationMode: 'exact',
    expectedExact: 'POSITIVE',
    expectedGroundTruth: 'POSITIVE',
    expectedOutput: 'POSITIVE'
  },
  {
    id: 'class_002_intent',
    category: 'Text Classification',
    categoryIt: 'Classificazione Testo',
    domainGroup: 'knowledge',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['classification', 'closed-label-set'],
    name: 'Intent Classification (INFORMATION)',
    prompt: "Classifica l'intento della frase «Vorrei sapere a che ora parte il treno per Roma». Scegli una sola etichetta tra BOOKING, INFORMATION, COMPLAINT. Rispondi solo con l'etichetta.",
    validationMode: 'exact',
    expectedExact: 'INFORMATION',
    expectedGroundTruth: 'INFORMATION',
    expectedOutput: 'INFORMATION'
  },
  {
    id: 'class_003_urgency',
    category: 'Text Classification',
    categoryIt: 'Classificazione Testo',
    domainGroup: 'knowledge',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['classification', 'closed-label-set'],
    name: 'Urgency Classification (HIGH)',
    prompt: "Classifica la priorità del messaggio «Il server di produzione è irraggiungibile per tutti i clienti». Scegli una sola etichetta tra LOW, MEDIUM, HIGH. Rispondi solo con l'etichetta.",
    validationMode: 'exact',
    expectedExact: 'HIGH',
    expectedGroundTruth: 'HIGH',
    expectedOutput: 'HIGH'
  },

  // 10. Data Transformation (3)
  {
    id: 'data_001_sort',
    category: 'Data Transformation',
    categoryIt: 'Trasformazione Dati',
    domainGroup: 'data',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['transformation', 'json'],
    name: 'Numeric Array Ascending Sort',
    prompt: 'Ordina numericamente in modo crescente la lista [9, 2, 7, 2, 5]. Restituisci esclusivamente un array JSON.',
    validationMode: 'json_exact',
    jsonExactSpec: { expected: [2, 2, 5, 7, 9], ignoreObjectKeyOrder: true },
    expectedOutput: [2, 2, 5, 7, 9]
  },
  {
    id: 'data_002_filter',
    category: 'Data Transformation',
    categoryIt: 'Trasformazione Dati',
    domainGroup: 'data',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['transformation', 'json'],
    name: 'Filter Even Numbers Preserving Order',
    prompt: "Dato l'array [3, 8, 11, 14, 17, 20], restituisci esclusivamente un array JSON contenente, nello stesso ordine, i numeri pari.",
    validationMode: 'json_exact',
    jsonExactSpec: { expected: [8, 14, 20], ignoreObjectKeyOrder: true },
    expectedOutput: [8, 14, 20]
  },
  {
    id: 'data_003_csv_json',
    category: 'Data Transformation',
    categoryIt: 'Trasformazione Dati',
    domainGroup: 'data',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['transformation', 'json'],
    name: 'CSV Row to Typed JSON Array',
    prompt: 'Converti la riga CSV `id,nome,attivo\n7,Lia,true` in JSON. Restituisci esclusivamente un array JSON con un oggetto; id deve essere numero e attivo booleano.',
    validationMode: 'json_exact',
    jsonExactSpec: { expected: [{ id: 7, nome: 'Lia', attivo: true }], ignoreObjectKeyOrder: true },
    expectedOutput: [{ id: 7, nome: 'Lia', attivo: true }]
  }
];

export const BAYESIAN_INSURANCE_TASKS: TestTaskItem[] = [
  {
    id: 'bn_001_cpt_accident',
    category: 'Bayesian Inference',
    categoryIt: 'Inferenza Bayesiana (BN)',
    domainGroup: 'bayesian',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['bayesian-network', 'insurance-bn', 'direct-cpt'],
    name: 'BN001 — P(Accident | Antilock=True, Mileage=FiveThou, DrivQuality=Poor)',
    prompt:
      'Rete Bayesiana Insurance. Tabella CPT deterministica per P(Accident | Antilock=True, Mileage=FiveThou, DrivQuality=Poor): None=0.70, Mild=0.20, Moderate=0.07, Severe=0.03. Restituisci esclusivamente un oggetto JSON con le probabilità a posteriori per gli stati None, Mild, Moderate, Severe.',
    validationMode: 'bayesian_distribution',
    bayesianSpec: {
      variable: 'Accident',
      states: ['None', 'Mild', 'Moderate', 'Severe'],
      expectedProbabilities: { None: 0.7, Mild: 0.2, Moderate: 0.07, Severe: 0.03 },
      tolerance: 0.0001,
      evidenceSummary: 'Antilock=True, Mileage=FiveThou, DrivQuality=Poor',
      experimentalMode: 'bayesian_reasoning',
      cptVerified: true
    },
    expectedOutput: { None: 0.7, Mild: 0.2, Moderate: 0.07, Severe: 0.03 }
  },
  {
    id: 'bn_002_diag_age_goodstudent',
    category: 'Bayesian Inference',
    categoryIt: 'Inferenza Bayesiana (BN)',
    domainGroup: 'bayesian',
    difficulty: 'medium',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['bayesian-network', 'insurance-bn', 'bayes-diagnostic'],
    name: 'BN002 — P(Age | GoodStudent=True)',
    prompt:
      'Sottografo Insurance BN: P(Age) = {Adolescent: 0.20, Adult: 0.60, Senior: 0.20}; P(GoodStudent=True | Age) = {Adolescent: 0.30, Adult: 0.05, Senior: 0.01}. Osservazione: GoodStudent=True. Calcola P(Age | GoodStudent=True) arrotondata a 4 decimali e restituisci esclusivamente JSON con chiavi Adolescent, Adult, Senior.',
    validationMode: 'bayesian_distribution',
    bayesianSpec: {
      variable: 'Age',
      states: ['Adolescent', 'Adult', 'Senior'],
      expectedProbabilities: { Adolescent: 0.6522, Adult: 0.3261, Senior: 0.0217 },
      tolerance: 0.0005,
      evidenceSummary: 'GoodStudent=True',
      experimentalMode: 'bayesian_reasoning',
      cptVerified: true
    },
    expectedOutput: { Adolescent: 0.6522, Adult: 0.3261, Senior: 0.0217 }
  },
  {
    id: 'bn_003_forward_thiscardam',
    category: 'Bayesian Inference',
    categoryIt: 'Inferenza Bayesiana (BN)',
    domainGroup: 'bayesian',
    difficulty: 'medium',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['bayesian-network', 'insurance-bn', 'marginalization'],
    name: 'BN003 — P(ThisCarDam) Forward Marginalization',
    prompt:
      'Sottografo Insurance BN: P(Accident) = {None: 0.70, Mild: 0.20, Moderate: 0.07, Severe: 0.03}. CPT P(ThisCarDam | Accident): None->{None:0.99,Mild:0.01,Moderate:0.00,Severe:0.00}; Mild->{None:0.10,Mild:0.80,Moderate:0.09,Severe:0.01}; Moderate->{None:0.02,Mild:0.18,Moderate:0.70,Severe:0.10}; Severe->{None:0.00,Mild:0.02,Moderate:0.18,Severe:0.80}. Calcola la distribuzione marginale P(ThisCarDam) a 4 decimali e restituisci esclusivamente JSON.',
    validationMode: 'bayesian_distribution',
    bayesianSpec: {
      variable: 'ThisCarDam',
      states: ['None', 'Mild', 'Moderate', 'Severe'],
      expectedProbabilities: { None: 0.7144, Mild: 0.1802, Moderate: 0.0724, Severe: 0.033 },
      tolerance: 0.0002,
      evidenceSummary: 'Prior Accident marginalized to ThisCarDam',
      experimentalMode: 'bayesian_reasoning',
      cptVerified: true
    },
    expectedOutput: { None: 0.7144, Mild: 0.1802, Moderate: 0.0724, Severe: 0.033 }
  },
  {
    id: 'bn_004_backward_medcost',
    category: 'Bayesian Inference',
    categoryIt: 'Inferenza Bayesiana (BN)',
    domainGroup: 'bayesian',
    difficulty: 'medium',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['bayesian-network', 'insurance-bn', 'diagnostic-posterior'],
    name: 'BN004 — P(Accident | MedCost=HundredThou)',
    prompt:
      'Sottografo Insurance BN: P(Accident) = {None: 0.70, Mild: 0.20, Moderate: 0.07, Severe: 0.03}; P(MedCost=HundredThou | Accident) = {None: 0.00, Mild: 0.05, Moderate: 0.25, Severe: 0.50}. Evidenza: MedCost=HundredThou. Calcola P(Accident | MedCost=HundredThou) a 4 decimali e restituisci esclusivamente JSON con chiavi None, Mild, Moderate, Severe.',
    validationMode: 'bayesian_distribution',
    bayesianSpec: {
      variable: 'Accident',
      states: ['None', 'Mild', 'Moderate', 'Severe'],
      expectedProbabilities: { None: 0.0, Mild: 0.2353, Moderate: 0.4118, Severe: 0.3529 },
      tolerance: 0.0005,
      evidenceSummary: 'MedCost=HundredThou',
      experimentalMode: 'bayesian_reasoning',
      cptVerified: true
    },
    expectedOutput: { None: 0.0, Mild: 0.2353, Moderate: 0.4118, Severe: 0.3529 }
  },
  {
    id: 'bn_005_explaining_away_drivquality',
    category: 'Bayesian Inference',
    categoryIt: 'Inferenza Bayesiana (BN)',
    domainGroup: 'bayesian',
    difficulty: 'hard',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['bayesian-network', 'insurance-bn', 'collider-posterior'],
    name: 'BN005 — P(DrivQuality | Accident=Severe, Antilock=True)',
    prompt:
      'Sottografo Insurance BN: P(DrivQuality) = {Poor: 0.25, Normal: 0.55, Excellent: 0.20}; P(Accident=Severe | DrivQuality, Antilock=True) = {Poor: 0.08, Normal: 0.02, Excellent: 0.005}. Evidenza: Accident=Severe, Antilock=True. Calcola P(DrivQuality | Accident=Severe, Antilock=True) a 4 decimali e restituisci esclusivamente JSON.',
    validationMode: 'bayesian_distribution',
    bayesianSpec: {
      variable: 'DrivQuality',
      states: ['Poor', 'Normal', 'Excellent'],
      expectedProbabilities: { Poor: 0.625, Normal: 0.3438, Excellent: 0.0312 },
      tolerance: 0.0005,
      evidenceSummary: 'Accident=Severe, Antilock=True',
      experimentalMode: 'bayesian_reasoning',
      cptVerified: true
    },
    expectedOutput: { Poor: 0.625, Normal: 0.3438, Excellent: 0.0312 }
  },
  {
    id: 'bn_006_dseparation_drivskill',
    category: 'Bayesian Inference',
    categoryIt: 'Inferenza Bayesiana (BN)',
    domainGroup: 'bayesian',
    difficulty: 'medium',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['bayesian-network', 'insurance-bn', 'd-separation'],
    name: 'BN006 — D-Separation P(DrivQuality | DrivSkill=Expert, Age=Adolescent)',
    prompt:
      'Nella catena causale Insurance BN Age -> RiskAversion -> DrivSkill -> DrivQuality, si osserva DrivSkill=Expert e Age=Adolescent. Per d-separazione, P(DrivQuality | DrivSkill=Expert, Age=Adolescent) = P(DrivQuality | DrivSkill=Expert) = {Poor: 0.05, Normal: 0.35, Excellent: 0.60}. Restituisci esclusivamente il JSON della distribuzione.',
    validationMode: 'bayesian_distribution',
    bayesianSpec: {
      variable: 'DrivQuality',
      states: ['Poor', 'Normal', 'Excellent'],
      expectedProbabilities: { Poor: 0.05, Normal: 0.35, Excellent: 0.6 },
      tolerance: 0.0001,
      evidenceSummary: 'DrivSkill=Expert, Age=Adolescent (d-separated)',
      experimentalMode: 'bayesian_reasoning',
      cptVerified: true
    },
    expectedOutput: { Poor: 0.05, Normal: 0.35, Excellent: 0.6 }
  }
];

export const LANGUAGE_EXTENDED_TASKS: TestTaskItem[] = [
  ...FULL_BENCHMARK_TASKS_30.filter(t => t.category === 'Reading Comprehension'),
  {
    id: 'trans_001_it_en',
    category: 'Translation',
    categoryIt: 'Traduzione',
    domainGroup: 'language',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'ground_truth',
    tags: ['translation', 'technical', 'numbers-preserved'],
    name: 'Technical IT → EN Translation (Constraints)',
    prompt: 'Traduci in inglese la frase tecnica preservando esattamente il numero 42.5 e il termine RAPL: «Il consumo misurato tramite RAPL è pari a 42.5 Joule». La risposta deve contenere "RAPL" e "42.5".',
    validationMode: 'regex',
    regexPattern: '(?=.*\\bRAPL\\b)(?=.*42\\.5)',
    regexFlags: 'i'
  },
  {
    id: 'summ_001_length_facts',
    category: 'Summarization',
    categoryIt: 'Sintesi & Riassunto',
    domainGroup: 'language',
    difficulty: 'medium',
    language: 'it',
    evaluationMode: 'hybrid',
    tags: ['summarization', 'fact-retention'],
    name: 'Factual Summary Under Length Limit',
    prompt: 'Riassumi in massimo 30 parole senza inventare dati: «CasualWatt separa il dominio energetico locale (host_rapl) da quello remoto cloud (cloud_server) per evitare somme fisicamente non valide». Deve menzionare host_rapl e cloud_server.',
    validationMode: 'regex',
    regexPattern: '(?=.*host_rapl)(?=.*cloud_server)',
    regexFlags: 'i'
  }
];

export const MAEF_CLEANROOM_SUITE_ID = 'suite-maef-cleanroom-v1';
export const MAEF_CLEANROOM_SUITE_VERSION = '1.0.1';
export const REQUIRED_MAEF_CLEANROOM_TASK_CLASSES = [
  'numeric_exact_or_tol',
  'structured_json_value',
  'code_execution',
  'bayesian_distribution',
  'instruction_constraints_only',
  'factual_open_ended',
  'hybrid_constrained_open_ended',
] as const;

export const MAEF_CLEANROOM_STANDARD_TASKS: TestTaskItem[] = [
  // 1. numeric_exact_or_tol & structured_json_value (2 deterministic closed tasks)
  {
    id: 'maef_cr_001_math_multi_step',
    category: 'Mathematical Reasoning',
    categoryIt: 'Ragionamento Matematico',
    domainGroup: 'reasoning',
    difficulty: 'medium',
    language: 'it',
    evaluationMode: 'ground_truth',
    taskClass: 'numeric_exact_or_tol',
    provenance: 'clean_room_original',
    contaminationRisk: 'none_original_authoring',
    tags: ['clean-room', 'maef-v1', 'numeric-exact-or-tol', 'numeric'],
    name: 'Multi-Step Energy Tariff Budget (148.5 EUR)',
    prompt:
      'Un cluster di laboratorio consuma 450 kWh in fascia diurna a 0,24 EUR/kWh e 225 kWh in fascia notturna a 0,18 EUR/kWh. Qual è il costo totale in EUR? Rispondi esclusivamente con il numero.',
    validationMode: 'numeric',
    numericSpec: { expected: 148.5, absoluteTolerance: 0.01, relativeTolerance: 0.0, unit: 'EUR' },
    expectedGroundTruth: '148.5',
    expectedOutput: 148.5,
  },
  {
    id: 'maef_cr_002_json_schema_extract',
    category: 'Information Extraction',
    categoryIt: 'Estrazione Informazioni',
    domainGroup: 'data',
    difficulty: 'medium',
    language: 'it',
    evaluationMode: 'ground_truth',
    taskClass: 'structured_json_value',
    provenance: 'clean_room_original',
    contaminationRisk: 'none_original_authoring',
    tags: ['clean-room', 'maef-v1', 'structured-json-value', 'json-exact'],
    name: 'Telemetry Incident Log JSON Extraction',
    prompt:
      'Dal log: «Sensore RAPL-04, nodo lab-nord, finestra 2026-11-18, energia 312.4 J, stato VALID». Restituisci esclusivamente un JSON con chiavi sensor_id, node, date, energy_j, status.',
    validationMode: 'json_exact',
    jsonExactSpec: {
      expected: {
        sensor_id: 'RAPL-04',
        node: 'lab-nord',
        date: '2026-11-18',
        energy_j: 312.4,
        status: 'VALID',
      },
      ignoreObjectKeyOrder: true,
      numericAbsoluteTolerance: 1e-6,
    },
    expectedOutput: {
      sensor_id: 'RAPL-04',
      node: 'lab-nord',
      date: '2026-11-18',
      energy_j: 312.4,
      status: 'VALID',
    },
  },
  // 2. code_execution (2 sandboxed Python tasks)
  {
    id: 'maef_cr_003_code_sliding_avg',
    category: 'Code Generation',
    categoryIt: 'Generazione Codice',
    domainGroup: 'coding',
    difficulty: 'medium',
    language: 'it',
    evaluationMode: 'ground_truth',
    taskClass: 'code_execution',
    provenance: 'clean_room_original',
    contaminationRisk: 'none_original_authoring',
    tags: ['clean-room', 'maef-v1', 'code-execution', 'python'],
    name: 'moving_average(values, window) — Python Sandbox',
    prompt:
      'Implementa in Python `moving_average(values, window)` che restituisca la lista delle medie mobili su finestre contigue di lunghezza `window` arrotondate a 2 decimali. Se `window <= 0` o `window > len(values)`, solleva `ValueError`. Restituisci solo codice Python.',
    validationMode: 'code_execution',
    codeExecutionSpec: {
      language: 'python',
      entryPoint: 'moving_average',
      tests: [
        { input: [[10, 20, 30, 40], 2], expectedOutput: [15.0, 25.0, 35.0] },
        { input: [[5, 5, 5], 3], expectedOutput: [5.0] },
        { input: [[1, 2, 4], 2], expectedOutput: [1.5, 3.0] },
        { input: [[1, 2], 0], expectedException: 'ValueError' },
        { input: [[1, 2], 3], expectedException: 'ValueError' },
      ],
    },
    referenceSolutionEvaluatorOnly:
      "def moving_average(values, window):\n    if window <= 0 or window > len(values):\n        raise ValueError('invalid window')\n    return [\n        round(sum(values[i:i + window]) / window, 2)\n        for i in range(len(values) - window + 1)\n    ]",
  },
  {
    id: 'maef_cr_004_code_rle_encode',
    category: 'Code Generation',
    categoryIt: 'Generazione Codice',
    domainGroup: 'coding',
    difficulty: 'medium',
    language: 'it',
    evaluationMode: 'ground_truth',
    taskClass: 'code_execution',
    provenance: 'clean_room_original',
    contaminationRisk: 'none_original_authoring',
    tags: ['clean-room', 'maef-v1', 'code-execution', 'python'],
    name: 'run_length_encode(text) — Python Sandbox',
    prompt:
      "Implementa in Python `run_length_encode(text)` che comprima una stringa in una lista di liste `[carattere, conteggio]` preservando l'ordine delle sequenze consecutive. Per stringa vuota restituisce `[]`. Restituisci solo codice Python.",
    validationMode: 'code_execution',
    codeExecutionSpec: {
      language: 'python',
      entryPoint: 'run_length_encode',
      tests: [
        { input: ['aaabbc'], expectedOutput: [['a', 3], ['b', 2], ['c', 1]] },
        { input: [''], expectedOutput: [] },
        { input: ['abba'], expectedOutput: [['a', 1], ['b', 2], ['a', 1]] },
        { input: ['zzzz'], expectedOutput: [['z', 4]] },
      ],
    },
    referenceSolutionEvaluatorOnly:
      "def run_length_encode(text):\n    if not text:\n        return []\n    out = [[text[0], 1]]\n    for ch in text[1:]:\n        if ch == out[-1][0]:\n            out[-1][1] += 1\n        else:\n            out.append([ch, 1])\n    return out",
  },
  // 3. bayesian_distribution (2 exact Bayes tasks)
  {
    id: 'maef_cr_005_bayes_sensor_fault',
    category: 'Bayesian Inference',
    categoryIt: 'Inferenza Bayesiana (BN)',
    domainGroup: 'bayesian',
    difficulty: 'medium',
    language: 'it',
    evaluationMode: 'ground_truth',
    taskClass: 'bayesian_distribution',
    provenance: 'clean_room_original',
    contaminationRisk: 'none_original_authoring',
    tags: ['clean-room', 'maef-v1', 'bayesian-distribution'],
    name: 'Bayes Posterior P(SensorState | Alert=True)',
    prompt:
      'Un sensore ha probabilità a priori P(Fault)=0.10 e P(Normal)=0.90. La probabilità di allarme è P(Alert=True | Fault)=0.90 e P(Alert=True | Normal)=0.05. Calcola la distribuzione a posteriori P(SensorState | Alert=True) con stati `Fault` e `Normal` e restituisci esclusivamente un oggetto JSON.',
    validationMode: 'bayesian_distribution',
    bayesianSpec: {
      variable: 'SensorState',
      states: ['Fault', 'Normal'],
      expectedProbabilities: { Fault: 0.6667, Normal: 0.3333 },
      tolerance: 0.001,
      evidenceSummary: 'Alert=True (clean-room Bayes exact)',
      experimentalMode: 'bayesian_reasoning',
      cptVerified: true,
    },
    expectedOutput: { Fault: 0.6667, Normal: 0.3333 },
  },
  {
    id: 'maef_cr_006_bayes_marginal_load',
    category: 'Bayesian Inference',
    categoryIt: 'Inferenza Bayesiana (BN)',
    domainGroup: 'bayesian',
    difficulty: 'medium',
    language: 'it',
    evaluationMode: 'ground_truth',
    taskClass: 'bayesian_distribution',
    provenance: 'clean_room_original',
    contaminationRisk: 'none_original_authoring',
    tags: ['clean-room', 'maef-v1', 'bayesian-distribution'],
    name: 'Forward Marginalization P(LoadLevel)',
    prompt:
      'Un server opera in regime Idle (P=0.40) o Busy (P=0.60). Dato Idle: P(High=0.10, Low=0.90). Dato Busy: P(High=0.75, Low=0.25). Calcola la distribuzione marginale P(LoadLevel) per gli stati `High` e `Low` e restituisci esclusivamente un oggetto JSON.',
    validationMode: 'bayesian_distribution',
    bayesianSpec: {
      variable: 'LoadLevel',
      states: ['High', 'Low'],
      expectedProbabilities: { High: 0.49, Low: 0.51 },
      tolerance: 0.001,
      evidenceSummary: 'Marginal over Regime in {Idle, Busy}',
      experimentalMode: 'bayesian_reasoning',
      cptVerified: true,
    },
    expectedOutput: { High: 0.49, Low: 0.51 },
  },
  // 4. instruction_constraints_only (2 programmatic L1 tasks)
  {
    id: 'maef_cr_007_ifeval_bullets_words',
    category: 'Instruction Following',
    categoryIt: 'Rispetto delle Istruzioni',
    domainGroup: 'instruction',
    difficulty: 'medium',
    language: 'it',
    evaluationMode: 'reference_free',
    taskClass: 'instruction_constraints_only',
    provenance: 'clean_room_original',
    contaminationRisk: 'none_original_authoring',
    tags: ['clean-room', 'maef-v1', 'instruction-constraints-only', 'l1-compliance'],
    name: 'Programmatic L1 Constraints (3 Bullets, <=300 Chars, Keywords)',
    prompt:
      'Scrivi una nota sintetica sulla misurazione energetica con esattamente 3 punti elenco (`- `), massimo 300 caratteri complessivi, includendo i termini `Joule` e `baseline` e senza mai usare la parola `approx`.',
    validationMode: 'non_empty',
    instructionConstraints: [
      { constraintId: 'c_bullets_3', constraintType: 'item_count', expectedSpec: '3 bullet items', expectedItemCount: 3 },
      { constraintId: 'c_len_max_300', constraintType: 'max_length', expectedSpec: '<= 300 chars', maxLength: 300 },
      {
        constraintId: 'c_inc_terms',
        constraintType: 'format_regex',
        expectedSpec: 'includes Joule and baseline',
        regexPattern: '(?=.*\\bJoule\\b)(?=.*\\bbaseline\\b)',
        regexFlags: 'is',
      },
      { constraintId: 'c_exc_approx', constraintType: 'forbidden_terms', expectedSpec: 'excludes approx', forbiddenTerms: ['approx'] },
    ],
  },
  {
    id: 'maef_cr_008_ifeval_json_schema_keys',
    category: 'Instruction Following',
    categoryIt: 'Rispetto delle Istruzioni',
    domainGroup: 'instruction',
    difficulty: 'easy',
    language: 'it',
    evaluationMode: 'reference_free',
    taskClass: 'instruction_constraints_only',
    provenance: 'clean_room_original',
    contaminationRisk: 'none_original_authoring',
    tags: ['clean-room', 'maef-v1', 'instruction-constraints-only', 'l1-compliance'],
    name: 'Programmatic L1 JSON Schema Keys & Length Budget',
    prompt:
      'Restituisci un oggetto JSON valido di massimo 240 caratteri con le chiavi `metric`, `unit` e `domain`, citando il dominio `host_rapl`.',
    validationMode: 'non_empty',
    instructionConstraints: [
      {
        constraintId: 'c_json_keys',
        constraintType: 'json_schema',
        expectedSpec: 'JSON keys metric,unit,domain',
        requiredJsonKeys: ['metric', 'unit', 'domain'],
      },
      { constraintId: 'c_len_max_240', constraintType: 'max_length', expectedSpec: '<= 240 chars', maxLength: 240 },
      {
        constraintId: 'c_inc_rapl',
        constraintType: 'format_regex',
        expectedSpec: 'includes host_rapl',
        regexPattern: 'host_rapl',
        regexFlags: 'i',
      },
    ],
  },
  // 5. factual_open_ended (2 open-ended factual synthesis tasks)
  {
    id: 'maef_cr_009_open_factual_ecpc',
    category: 'Factual Knowledge',
    categoryIt: 'Conoscenze Fattuali',
    domainGroup: 'knowledge',
    difficulty: 'hard',
    language: 'it',
    evaluationMode: 'hybrid',
    taskClass: 'factual_open_ended',
    provenance: 'clean_room_original',
    contaminationRisk: 'none_original_authoring',
    tags: ['clean-room', 'maef-v1', 'factual-open-ended', 'l3-l4-routed'],
    name: 'Open-Ended Factual: ECPC vs Energy per Correct Output Token',
    prompt:
      'Spiega in modo conciso la differenza metrologica tra ECPC (Energy Cost Per Correct Response) ed energia per token di output delle sole risposte corrette, chiarendo quali tentativi entrano al numeratore di ciascuna metrica.',
    validationMode: 'non_empty',
    expectedGroundTruth:
      "ECPC somma l'energia di tutti i tentativi energeticamente eleggibili (inclusi quelli errati) dividendola per il numero di risposte corrette; l'energia per token di output delle risposte corrette divide invece l'energia lorda delle sole risposte corrette per i token di output prodotti dalle sole risposte corrette.",
  },
  {
    id: 'maef_cr_010_open_factual_negative_inc',
    category: 'Factual Knowledge',
    categoryIt: 'Conoscenze Fattuali',
    domainGroup: 'knowledge',
    difficulty: 'hard',
    language: 'it',
    evaluationMode: 'hybrid',
    taskClass: 'factual_open_ended',
    provenance: 'clean_room_original',
    contaminationRisk: 'none_original_authoring',
    tags: ['clean-room', 'maef-v1', 'factual-open-ended', 'l3-l4-routed'],
    name: 'Open-Ended Factual: Why Negative Incremental Energy Is Not Clamped',
    prompt:
      "Perché nella sottrazione di baseline l'energia incrementale negativa (E_inc < 0) non deve essere troncata a zero prima dell'aggregazione statistica?",
    validationMode: 'non_empty',
    expectedGroundTruth:
      "Troncare a zero i valori negativi dovuti a rumore di fondo o deriva termica introduce un bias positivo sistematico nella media e distorce l'incertezza; preservare il segno consente stime non distorte e rende trasparente il superamento della soglia di rumore.",
  },
  // 6. hybrid_constrained_open_ended (2 L1 + L3/L4 tasks)
  {
    id: 'maef_cr_011_hybrid_two_sentences',
    category: 'Reading Comprehension',
    categoryIt: 'Comprensione del Testo',
    domainGroup: 'language',
    difficulty: 'medium',
    language: 'it',
    evaluationMode: 'hybrid',
    taskClass: 'hybrid_constrained_open_ended',
    provenance: 'clean_room_original',
    contaminationRisk: 'none_original_authoring',
    tags: ['clean-room', 'maef-v1', 'hybrid-constrained-open-ended', 'l1-plus-l3-l4'],
    name: 'Hybrid Constrained Open-Ended: Host vs Cloud Energy Domains',
    prompt:
      'In massimo 280 caratteri, spiega perché `host_rapl` e `cloud_server` non vanno sommati direttamente in un singolo totale non etichettato. Includi entrambi i termini e non scrivere `0 J`.',
    validationMode: 'non_empty',
    expectedGroundTruth:
      "host_rapl è energia misurata localmente sul silicio del nodo, mentre cloud_server è un'energia stimata o modellata da infrastruttura remota con perimetro e incertezza diversi; sommarli senza separazione invalida il confronto metrologico.",
    instructionConstraints: [
      { constraintId: 'c_len_max_280', constraintType: 'max_length', expectedSpec: '<= 280 chars', maxLength: 280 },
      {
        constraintId: 'c_inc_domains',
        constraintType: 'format_regex',
        expectedSpec: 'includes host_rapl and cloud_server',
        regexPattern: '(?=.*host_rapl)(?=.*cloud_server)',
        regexFlags: 'is',
      },
      { constraintId: 'c_exc_0j', constraintType: 'forbidden_terms', expectedSpec: 'excludes 0 J', forbiddenTerms: ['0 J'] },
    ],
  },
  {
    id: 'maef_cr_012_hybrid_json_explanation',
    category: 'Structured Output',
    categoryIt: 'Output Strutturato JSON',
    domainGroup: 'data',
    difficulty: 'hard',
    language: 'it',
    evaluationMode: 'hybrid',
    taskClass: 'hybrid_constrained_open_ended',
    provenance: 'clean_room_original',
    contaminationRisk: 'none_original_authoring',
    tags: ['clean-room', 'maef-v1', 'hybrid-constrained-open-ended', 'l1-plus-l3-l4'],
    name: 'Hybrid Constrained JSON: Why Synthetic Fixtures Cannot Calibrate Judge',
    prompt:
      'Restituisci un oggetto JSON valido con chiavi `principle` e `reason` (massimo 320 caratteri) che spieghi perché le fixture sintetiche non possono mai promuovere un Semantic Judge allo stato `calibrated`.',
    validationMode: 'non_empty',
    expectedGroundTruth:
      'Le fixture sintetiche o generate da LLM non rappresentano un riferimento umano indipendente e introducono circolarità e bias di famiglia; la promozione a calibrated richiede annotazioni umane cieche con accordo inter-annotatore verificato.',
    instructionConstraints: [
      {
        constraintId: 'c_json_keys',
        constraintType: 'json_schema',
        expectedSpec: 'JSON keys principle,reason',
        requiredJsonKeys: ['principle', 'reason'],
      },
      { constraintId: 'c_len_max_320', constraintType: 'max_length', expectedSpec: '<= 320 chars', maxLength: 320 },
    ],
  },
];

export function validateCleanRoomSuite(
  tasks: TestTaskItem[] = MAEF_CLEANROOM_STANDARD_TASKS,
  suiteId = MAEF_CLEANROOM_SUITE_ID,
  suiteVersion = MAEF_CLEANROOM_SUITE_VERSION
): CleanRoomSuiteAudit {
  const classCounts: Record<string, number> = {};
  for (const cls of REQUIRED_MAEF_CLEANROOM_TASK_CLASSES) {
    classCounts[cls] = 0;
  }
  const seenIds = new Set<string>();
  const duplicateTaskIds: string[] = [];
  const contaminationViolations: string[] = [];

  for (const task of tasks) {
    if (seenIds.has(task.id)) {
      duplicateTaskIds.push(task.id);
    }
    seenIds.add(task.id);

    if (task.taskClass && task.taskClass in classCounts) {
      classCounts[task.taskClass] += 1;
    } else {
      contaminationViolations.push(`${task.id}:invalid_or_missing_task_class`);
    }

    if (task.provenance !== 'clean_room_original') {
      contaminationViolations.push(`${task.id}:non_cleanroom_provenance`);
    }
    if (task.contaminationRisk !== 'none_original_authoring') {
      contaminationViolations.push(`${task.id}:contamination_risk_not_none`);
    }
    if (
      (task.taskClass === 'instruction_constraints_only' ||
        task.taskClass === 'hybrid_constrained_open_ended') &&
      (!task.instructionConstraints || task.instructionConstraints.length === 0)
    ) {
      contaminationViolations.push(`${task.id}:missing_instruction_constraints`);
    }
    if (task.taskClass === 'factual_open_ended' && !task.expectedGroundTruth) {
      contaminationViolations.push(`${task.id}:missing_open_ended_reference`);
    }
  }

  const missingTaskClasses = REQUIRED_MAEF_CLEANROOM_TASK_CLASSES.filter(
    cls => classCounts[cls] === 0
  );
  const uniqueDuplicates = Array.from(new Set(duplicateTaskIds)).sort();
  const passed =
    tasks.length > 0 &&
    missingTaskClasses.length === 0 &&
    uniqueDuplicates.length === 0 &&
    contaminationViolations.length === 0;

  return {
    suiteId,
    suiteVersion,
    totalTasks: tasks.length,
    classCounts,
    missingTaskClasses: [...missingTaskClasses],
    duplicateTaskIds: uniqueDuplicates,
    contaminationViolations,
    passed,
  };
}

export const STANDARD_BENCHMARK_SUITES: TestSchemaSuite[] = [
  {
    id: 'casualwatt_full_benchmark_10_categories_v1',
    name: 'Full Benchmark - 10 Categories (30 Tasks)',
    description:
      'Suite standardizzata completa per confrontare SLM e LLM su 10 categorie deterministiche (Code Execution, Math, Extraction, JSON Exact, Reading, Logic, Instruction, Knowledge, Classification, Data Transformation).',
    createdAtUtc: '2026-12-04T00:00:00Z',
    version: '1.0.0',
    isStandardized: true,
    domainGroup: 'all',
    evaluationMode: 'ground_truth',
    executionConfig: { repetitions: 3, temperature: 0, timeoutSeconds: 60 },
    tasks: FULL_BENCHMARK_TASKS_30
  },
  {
    id: 'suite-lib-basic',
    name: 'Basic Capabilities (9 Tasks)',
    description: 'Capacità fondamentali: Information Extraction, Structured Output JSON e Instruction Following deterministico.',
    createdAtUtc: '2026-12-04T00:00:00Z',
    version: '1.0.0',
    isStandardized: true,
    domainGroup: 'data',
    evaluationMode: 'ground_truth',
    executionConfig: { repetitions: 3, temperature: 0, timeoutSeconds: 45 },
    tasks: FULL_BENCHMARK_TASKS_30.filter(t =>
      ['Information Extraction', 'Structured Output', 'Instruction Following'].includes(t.category)
    )
  },
  {
    id: 'suite-lib-reasoning',
    name: 'Reasoning Benchmark (6 Tasks)',
    description: 'Ragionamento matematico numerico con tolleranze esplicite e deduzione logica deterministica.',
    createdAtUtc: '2026-12-04T00:00:00Z',
    version: '1.0.0',
    isStandardized: true,
    domainGroup: 'reasoning',
    evaluationMode: 'ground_truth',
    executionConfig: { repetitions: 3, temperature: 0, timeoutSeconds: 45 },
    tasks: FULL_BENCHMARK_TASKS_30.filter(t =>
      ['Mathematical Reasoning', 'Logical Reasoning'].includes(t.category)
    )
  },
  {
    id: 'suite-lib-coding',
    name: 'Coding Benchmark (3 Tasks)',
    description: 'Generazione di codice Python eseguita in sandbox isolata con unit test automatici e verifica eccezioni.',
    createdAtUtc: '2026-12-04T00:00:00Z',
    version: '1.0.0',
    isStandardized: true,
    domainGroup: 'coding',
    evaluationMode: 'ground_truth',
    executionConfig: { repetitions: 3, temperature: 0, timeoutSeconds: 60 },
    tasks: FULL_BENCHMARK_TASKS_30.filter(t => t.category === 'Code Generation')
  },
  {
    id: 'suite-lib-language',
    name: 'Language Benchmark (5 Tasks)',
    description: 'Comprensione del testo con ground truth, traduzione tecnica con vincoli e sintesi con conservazione dei fatti.',
    createdAtUtc: '2026-12-04T00:00:00Z',
    version: '1.0.0',
    isStandardized: true,
    domainGroup: 'language',
    evaluationMode: 'hybrid',
    executionConfig: { repetitions: 1, temperature: 0, timeoutSeconds: 45 },
    tasks: LANGUAGE_EXTENDED_TASKS
  },
  {
    id: 'suite-lib-knowledge',
    name: 'Knowledge & Classification Benchmark (6 Tasks)',
    description: 'Conoscenze fattuali chiuse (scienza, informatica, geografia) e classificazione testuale a etichette chiuse.',
    createdAtUtc: '2026-12-04T00:00:00Z',
    version: '1.0.0',
    isStandardized: true,
    domainGroup: 'knowledge',
    evaluationMode: 'ground_truth',
    executionConfig: { repetitions: 3, temperature: 0, timeoutSeconds: 45 },
    tasks: FULL_BENCHMARK_TASKS_30.filter(t =>
      ['Factual Knowledge', 'Text Classification'].includes(t.category)
    )
  },
  {
    id: 'suite-lib-bayesian-insurance',
    name: 'Insurance Bayesian Network Benchmark (6 Tasks)',
    description:
      'Suite probabilistica autonoma sul dominio Insurance BN: valida JSON, completezza stati, somma probabilità ≈ 1.0, tolleranza numerica, MAE/RMSE dei posteriori e Top-State Accuracy (modalità sperimentali separate: bayesian_reasoning vs bayesian_tool_use).',
    createdAtUtc: '2026-12-04T00:00:00Z',
    version: '1.0.0',
    isStandardized: true,
    domainGroup: 'bayesian',
    evaluationMode: 'ground_truth',
    bayesianExperimentMode: 'bayesian_reasoning',
    executionConfig: { repetitions: 1, temperature: 0, timeoutSeconds: 60 },
    tasks: BAYESIAN_INSURANCE_TASKS
  },
  {
    id: 'suite-maef-cleanroom-v1',
    name: 'MAEF v1.0.1 Clean-Room Standardized Suite (12 Tasks)',
    description:
      'Suite clean-room originale (zero contaminazione da dataset pubblici) su tutte le 7 classi canoniche MAEF: numeric_exact_or_tol, structured_json_value, code_execution, bayesian_distribution, instruction_constraints_only (L1 puro), factual_open_ended (L3/L4) e hybrid_constrained_open_ended (L1+L3/L4).',
    createdAtUtc: '2026-12-05T00:00:00Z',
    version: '1.0.1',
    isStandardized: true,
    provenance: 'clean_room_original',
    domainGroup: 'all',
    evaluationMode: 'hybrid',
    executionConfig: { repetitions: 3, temperature: 0, timeoutSeconds: 60 },
    tasks: MAEF_CLEANROOM_STANDARD_TASKS
  }
];
