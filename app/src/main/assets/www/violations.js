/* Syfer: plain-language headlines for NYC Health Department violation text.
 *
 * Violation codes have been reused for different things over the years
 * (04K was once a thermometer rule and is now rats), so headlines are matched
 * on the official wording, never on the code. First matching rule wins, so
 * order matters. Anything unmatched falls back to its first sentence.
 *
 * cat: pest | temp | food | hygiene | facility | admin
 * An optional fourth item names a specific icon (see icons.js); otherwise the category's icon is used.
 */
(function (root) {
  'use strict';

  var RULES = [
    // --- Pests ---
    [/\bmice\b/, 'Mice', 'pest', 'rat'],
    [/\brats?\b/, 'Rats', 'pest', 'rat'],
    [/roach/, 'Live roaches', 'pest', 'bug'],
    [/\bflies\b|flying insects/, 'Flies', 'pest', 'bug'],
    [/live animals?\b/, 'Live animal in the restaurant', 'pest', 'paw-print'],
    [/harborage|vermin proof|conducive to/, 'Conditions that attract pests', 'pest', 'bug'],
    [/pest management|extermination/, 'No pest-control contract or records', 'pest', 'file-text'],
    [/pesticide|bait station|toxic chemical/, 'Pesticides or chemicals stored or used unsafely', 'pest', 'spray-can'],

    // --- Workers and hygiene (before smoking and hand-sink rules) ---
    [/does not wash hands/, 'Workers not washing hands', 'hygiene', 'hand'],
    [/bare hand contact/, 'Bare hands touching ready-to-eat food', 'hygiene', 'hand'],
    [/infected wound|communicable disease/, 'Sick worker handling food', 'hygiene', 'user-round-x'],
    [/personal cleanliness/, 'Worker hygiene problems', 'hygiene', 'chef-hat'],
    [/tobacco.{0,40}eating,? or drinking/, 'Eating, drinking or smoking where food is prepared', 'hygiene', 'cigarette'],
    [/wash hands sign|hand wash sign/, 'No "wash hands" sign', 'admin'],
    [/hand ?washing facility/, 'Hand-washing sink missing or unusable', 'hygiene', 'droplets'],

    // --- Dishwashing (before thermometer: old wording mentions one) ---
    [/dishwashing and ware washing|immersion basket/, 'Dishwashing not cleaning or sanitizing properly', 'facility', 'bubbles'],
    [/no facilities available to wash/, 'No way to wash and sanitize utensils', 'facility', 'bubbles'],

    // --- Temperature ---
    [/not cooked to required/, 'Food not cooked hot enough', 'temp', 'flame'],
    [/raw or undercooked and written notice/, 'No warning about raw or undercooked food', 'admin'],
    [/cold (tcs )?food.{0,20}held above/, 'Cold food kept too warm', 'temp', 'thermometer-snowflake'],
    [/hot (tcs )?food.{0,20}not held/, 'Hot food not kept hot enough', 'temp', 'thermometer-sun'],
    [/reheated to 165/, 'Food not reheated properly', 'temp', 'flame'],
    [/not heated to 140/, 'Pre-cooked food not heated enough', 'temp', 'flame'],
    [/not cooled/, 'Food cooled too slowly', 'temp', 'thermometer-snowflake'],
    [/thaw/, 'Food thawed improperly', 'temp', 'snowflake'],
    [/insufficient or no (hot holding|refrigerated)/, 'Not enough equipment to keep food hot or cold', 'temp', 'refrigerator'],
    [/thermometer.{0,60}(refrigerat|cold storage|hot holding equipment)/, 'No thermometer in fridge or hot-holding unit', 'temp', 'thermometer'],
    [/thermometer|thermocouple/, 'No food thermometer available', 'temp', 'thermometer'],

    // --- Food handling and sourcing ---
    [/food contact surface not properly washed/, 'Food surfaces not washed and sanitized', 'food', 'sparkles'],
    [/wiping cloths/, 'Wiping cloths dirty or stored improperly', 'food', 'sparkles'],
    [/sanitized equipment or utensil/, 'Clean utensils stored or used improperly', 'food', 'utensils'],
    [/not protected from potential source of contamination/, 'Food not protected from contamination', 'food', 'shield-alert'],
    [/adulterated, contaminated/, 'Contaminated or spoiled food', 'food', 'biohazard'],
    [/adulterated or misbranded/, 'Adulterated or mislabeled food', 'food', 'biohazard'],
    [/unapproved or unknown source/, 'Food from an unapproved source', 'food', 'truck'],
    [/shellfish/, 'Shellfish source not documented', 'food', 'shell'],
    [/cracked whole eggs/, 'Cracked or unpasteurized eggs', 'food', 'egg'],
    [/unpasteurized milk/, 'Unpasteurized milk served', 'food', 'milk'],
    [/milk or milk product undated/, 'Milk undated or expired', 'food', 'milk'],
    [/juice packaged/, 'Juice not labeled properly', 'food', 'cup-soda'],
    [/potable water/, 'Water supply not safe', 'food', 'glass-water'],
    [/raw fruit or vegetable not properly washed/, 'Produce not washed', 'food', 'carrot'],
    [/canned food|food package/, 'Damaged cans not set aside', 'food', 'package-x'],
    [/re-served/, 'Food re-served to customers', 'food', 'utensils-crossed'],
    [/prohibited substance/, 'Food containing a prohibited substance', 'food', 'biohazard'],
    [/living or sleeping quarters/, 'Food handled in living quarters', 'food', 'bed-double'],
    [/outdoor, street or sidewalk cooking/, 'Unapproved outdoor cooking', 'food', 'flame'],

    // --- Facility ---
    [/contaminated by sewage/, 'Sewage or liquid waste in food area', 'facility', 'waves'],
    [/anti-siphonage|plumbing not/, 'Plumbing or drainage problem', 'facility'],
    [/sewage disposal system/, 'Sewage system problem', 'facility', 'waves'],
    [/noxious gas|carbon monoxide/, 'Harmful gas detected', 'facility', 'wind'],
    [/toilet facility not provided/, 'No toilet for staff or customers', 'facility', 'toilet'],
    [/toilet facility not maintained/, 'Restroom not maintained or stocked', 'facility', 'toilet'],
    [/non-food contact surface/, 'Equipment or surfaces dirty or poorly maintained', 'facility'],
    [/food contact surface|design, construction, materials/, 'Food surfaces worn or hard to clean', 'facility'],
    [/sanitization not provided/, 'Dishwashing not cleaning or sanitizing properly', 'facility', 'bubbles'],
    [/single service/, 'Single-use items reused or unprotected', 'facility', 'cup-soda'],
    [/garbage/, 'Garbage not covered or stored properly', 'facility', 'trash-2'],
    [/ventilation/, 'Poor ventilation', 'facility', 'fan'],
    [/lighting/, 'Lighting inadequate or unshielded', 'facility', 'lightbulb'],
    [/nuisance/, 'Unsafe or unsanitary conditions', 'facility', 'triangle-alert'],

    // --- Paperwork, signs and other city rules ---
    [/food protection certificate.{0,20}not held/, 'No certified food-safety supervisor on duty', 'admin'],
    [/food protection certificate/, 'Food protection certificate not shown', 'admin'],
    [/standard operating procedure/, 'No approved procedure for reusable containers', 'admin'],
    [/haccp|\brop\b/, 'Special food-process plan or equipment not approved', 'admin'],
    [/letter grade|grade pending/, 'Grade card not posted', 'admin'],
    [/choking first aid/, 'Required safety posters missing', 'admin'],
    [/allerg/, 'Allergy notice missing', 'admin'],
    [/healthy eating/, 'Healthy-eating information not posted', 'admin'],
    [/inspection lookup/, 'Inspection lookup link not posted', 'admin'],
    [/straw|stirrer|polystyrene|organics/, 'Plastics or waste-sorting rule', 'admin'],
    [/calori|sodium|nutrition|trans.?fat|children's meal/, 'Menu labeling or nutrition rule', 'admin'],
    [/smok|tobacco|ashtray|sfaa|hookah|cigarette/, 'Smoking rule', 'admin', 'cigarette'],
    [/duties of an officer/, 'Inspector obstructed', 'admin'],
    [/permit/, 'Permit not valid or not displayed', 'admin'],
    [/order of the board|notice posted|false, untrue/, 'Health Department order or document problem', 'admin']
  ];

  function firstSentence(text) {
    var s = String(text).split(/(?<=[.;:])\s/)[0].replace(/[.;:]$/, '');
    if (s.length > 64) s = s.slice(0, 61).replace(/\s+\S*$/, '') + '…';
    return s;
  }

  /** @returns {{title:string, cat:string, matched:boolean}} */
  function summarize(description) {
    var d = String(description || '').trim();
    if (!d) return { title: 'Violation recorded without details', cat: 'admin', matched: false };
    var low = d.toLowerCase().replace(/[’‘]/g, "'");
    for (var i = 0; i < RULES.length; i++) {
      if (RULES[i][0].test(low)) return { title: RULES[i][1], cat: RULES[i][2], icon: RULES[i][3] || '', matched: true };
    }
    return { title: firstSentence(d), cat: 'admin', matched: false };
  }

  var api = { summarize: summarize, RULES: RULES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SyferViolations = api;
})(typeof self !== 'undefined' ? self : this);
