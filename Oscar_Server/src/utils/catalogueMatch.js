// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * catalogueMatch.js — reference scenarios adapted to the company they are
 * copied into (#681, part 2). Pure: plain objects in, plain objects out.
 *
 * A reference scenario comes from the simulator's data file. Before it is
 * copied, adaptReferenceScenario() replaces what only the simulator's
 * provider gives with what the company's Test Framework declares (an overrule
 * code), removes what cannot be guessed (a product code), takes a tariff
 * the framework declares that fits the after-sale, and says what is left: `toComplete` (the
 * scenario cannot run as it is) and `toCheck` (it can, if the provider's data
 * has what it needs and OSCAR cannot see it in the Test Data: a mandatory
 * reservation, a first class, passenger details asked for).
 *
 * suggestTrip() proposes, for each trip of the copy, the train or journey of
 * the company's Test Data to use: a journey of as many legs when the trip has
 * several, else the first train. The person copying can change it.
 */

const { ageRangesOf } = require('./scenarioCatalogue');
const { stopKey } = require('../../public/js/journey-planner.js');
const { declaredCards, passengersWithCard } = require('./reductionCards');
const { declaredProducts, declaredGroupProducts } = require('./namedProducts');
const { fareClusterFor, freeUnderAgeOf } = require('./fareDeclarations');

const arr = (v) => (Array.isArray(v) ? v : []);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// #1775: a switch of a scenario is on as the run reads it, one rule for all.
const { isArmedValue } = require('../../public/js/framework-rules.js');

// The overrule codes OSDM lists (the ones the editor offers, #596).
const OVERRULE_CODES = [
  'CONNECTION_BROKEN', 'SALES_STAFF_ERROR', 'STRIKE', 'TECHNICAL_FAILURE',
  'DISRUPTION', 'PAYMENT_FAILURE', 'DELAY_COMPENSATION', 'DEATH',
  'INABILITY_TO_TRAVEL', 'JOURNEY_OBSOLETE', 'CERTIFIED_MEDICAL_CONDITION',
  'EQUIPMENT_FAILURE', 'PRM_SUPPORT_UNAVAILABLE', 'STOP_NOT_SERVED',
  'TICKET_NOT_USED', 'EXTERNAL_COMPENSATION',
];

/** The framework config as stored (legacy rows nest it under `config`). */
function frameworkOf(config) {
  if (isObj(config) && isObj(config.config)) return config.config;
  return isObj(config) ? config : {};
}

// The overrule code a copied scenario sends: one the framework declares for
// refunds, or for the refusal probe (#596) one it does not. `null` when there
// is none to take.
function overruleFor(scenario, framework) {
  const declared = arr(framework.iropsCodes?.refund).filter((c) => typeof c === 'string' && c !== '');
  if (isArmedValue(scenario.overruleCodeExpectRejection)) {
    return OVERRULE_CODES.find((c) => !declared.includes(c)) || null;
  }
  return declared.includes(scenario.overruleCode) ? scenario.overruleCode : (declared[0] || null);
}

// Most flexible first: the order in which an after-sale tariff is chosen.
const FLEXIBILITIES = ['FULL_FLEXIBLE', 'SEMI_FLEXIBLE', 'NON_FLEXIBLE'];

// The flexibilities the Test Framework declares.
const declaredFlexibilities = (framework) => arr(framework.offerCriteria?.flexibilities)
  .filter((f) => typeof f === 'string' && f !== '');

// The flexibility of an after-sale scenario (#687). The scenario's own when
// the framework declares it, unless it is the non-flexible one; else the most
// flexible the framework declares. A provider may sell only non-flexible
// tariffs and still refund them: then NON_FLEXIBLE, never a flexibility it
// does not sell. With nothing declared, FULL_FLEXIBLE, as before.
function afterSaleFlexibility(own, framework) {
  const declared = declaredFlexibilities(framework);
  if (!declared.length) return own && own !== 'NON_FLEXIBLE' ? own : 'FULL_FLEXIBLE';
  if (own && own !== 'NON_FLEXIBLE' && declared.includes(own)) return own;
  return FLEXIBILITIES.find((f) => declared.includes(f)) || declared[0];
}

// The flexibility of any other scenario that asks for one (#691): its own
// when the framework declares it, else the most flexible declared. With
// nothing declared, unchanged.
function saleFlexibility(own, framework) {
  const declared = declaredFlexibilities(framework);
  if (!declared.length || declared.includes(own)) return own;
  return FLEXIBILITIES.find((f) => declared.includes(f)) || declared[0];
}

const CARDS_TO_CHECK = 'the passengers\' reduction cards must be ones the provider accepts';
const PRODUCT_TO_COMPLETE = 'the provider\'s product (expectedProduct)';

// What a reference scenario needs that OSCAR cannot see in the Test Data.
function needsToCheck(needs) {
  const out = [];
  for (const kind of arr(needs.reservations)) {
    out.push(`the chosen train must carry ${kind === 'MANDATORY' ? 'a mandatory' : 'an optional'} seat reservation`);
  }
  if (arr(needs.legClasses).length) out.push(`each leg must be sold in its class: ${needs.legClasses.join(', ')}`);
  if (needs.requestedInformation) out.push('the provider must ask for passenger details on the chosen trip');
  if (needs.reductionCards) out.push(CARDS_TO_CHECK);
  // #1643: the simulator's journey over several carriers is not the provider's.
  if (arr(needs.throughTicket).length) {
    out.push(`the chosen journey must be one the provider sells as a through ticket (${needs.throughTicket.join(', ')}); the legs its offer must cover (coveredLegs) are kept on a journey of as many legs as the simulator's, and left out on another`);
  }
  return out;
}

/**
 * A reference scenario as it is copied into a company with this framework:
 * { scenario, toComplete, toCheck }. The scenario given is not changed.
 */
function adaptReferenceScenario(scenario, needs, frameworkConfig) {
  const framework = frameworkOf(frameworkConfig);
  const n = isObj(needs) ? needs : {};
  const out = structuredClone(scenario);
  const toComplete = [];

  if (arr(n.providerValues).includes('overruleCode')) {
    const code = overruleFor(out, framework);
    out.overruleCode = code;
    if (!code) toComplete.push('an overrule code: declare the provider\'s codes for refunds in the Test Framework (IROPS)');
  }
  if (arr(n.providerValues).includes('expectedProduct')) {
    delete out.expectedProduct;
    toComplete.push(PRODUCT_TO_COMPLETE);
  }
  // #1266: a product selected by the simulator's code: the provider has its own.
  if (arr(n.providerValues).includes('productCode') && isObj(out.offerSearchCriteria)) {
    const selections = arr(out.offerSearchCriteria.productSelections);
    const codes = selections.filter((p) => isObj(p) && typeof p.productCode === 'string' && p.productCode.trim()).map((p) => p.productCode);
    out.offerSearchCriteria.productSelections = selections.filter((p) => !(isObj(p) && codes.includes(p.productCode)));
    toComplete.push(`the provider's product code to select (Offer search → Product selections, now the simulator's ${codes.join(', ')})`);
  }
  // #1258: the simulator's stop places, lookup name and zones mean nothing
  // at another provider.
  if (arr(n.providerValues).includes('nonTripPlaces')) {
    toComplete.push('the stop places to sell between, of the provider (Trip → Stop places, now the simulator\'s)');
  }
  if (arr(n.providerValues).includes('placeLookup')) {
    toComplete.push('a name the provider\'s POST /places finds stop places for (Trip → Look up by name, now the simulator\'s)');
  }
  if (arr(n.providerValues).includes('nonTripZones')) {
    toComplete.push('a zone of the provider, its id and carrier (Trip → Zone; empty: the first of GET /zones)');
  }
  // #1449: the stop place whose zone is asked is one of the simulator's.
  if (arr(n.providerValues).includes('zoneOf')) {
    toComplete.push('a stop place of the provider in one of its zones, whose zone is asked (Trip → Zone of a stop place of the trip, now the simulator\'s)');
  }
  // #1524: a direct booking names the simulator's product, its price and catalogue version.
  if (arr(n.providerValues).includes('directBooking')) {
    const direct = isObj(out.directBooking) ? out.directBooking : {};
    // #1528: a direct booking of fares names fares of the provider's offline delivery.
    if (Array.isArray(direct.fares)) {
      toComplete.push(`the fares the provider sells without an offer asked first, one per passenger, each as its offline fare delivery names it, with the id of that delivery and its price (optional but for a sale already paid, #1636) (Scenario Parameters → Direct booking, now the simulator's ${direct.fares.map((f) => f?.fareRef).filter(Boolean).join(', ') || 'fares'})`);
    } else {
      toComplete.push(`the product the provider sells without an offer asked first, its price for these passengers (optional but for a sale already paid, #1636) and the version of the catalogue it comes from (Scenario Parameters → Direct booking, now the simulator's ${direct.productId || 'product'})`);
    }
  }
  // #1266: the simulator's NUTS codes are made up.
  if (arr(n.providerValues).includes('nutsCodes')) {
    toComplete.push('the NUTS codes of the provider\'s regions (Trip → NUTS codes; empty: those of the first zone of GET /zones that lists some)');
  }
  // #1266: the simulator's lost card is no card of the provider's, and the
  // holder of a lost ticket must be one the provider knows. (The unknown card
  // of the refusal probe is made up, and stays unknown: kept.)
  if (arr(n.providerValues).includes('lostCard')) {
    const number = isObj(out.lostCard) ? out.lostCard.number : null;
    delete out.lostCard;
    toComplete.push(`a lost card the provider knows, its number and code (Scenario Parameters → Lost card number and code, now the simulator's ${number || 'card'})`);
  }
  if (arr(n.providerValues).includes('lostTicketHolder')) {
    toComplete.push('the holder of a lost ticket the provider knows: the passenger\'s last name and date of birth (Passengers, now the simulator\'s)');
  }
  // #766 PR 4: the simulator's coach and place mean nothing on another train.
  if (arr(n.providerValues).includes('referencePlace')) {
    toComplete.push(`a coach and place of the provider's train to sit near (referencePlace, now the simulator's ${out.referencePlace})`);
  }
  const toCheck = needsToCheck(n);
  // An after-sale needs a tariff that allows it, among those the provider
  // sells: the Test Framework's flexibilities (#687).
  if (n.tariff === 'REFUNDABLE' || n.tariff === 'EXCHANGEABLE') {
    out.desiredFlexibility = afterSaleFlexibility(out.desiredFlexibility, framework);
    if (out.desiredFlexibility === 'NON_FLEXIBLE') {
      toCheck.push(`the provider's non-flexible tariff must allow the ${n.tariff === 'REFUNDABLE' ? 'refund' : 'exchange'}`);
    }
  } else if (out.desiredFlexibility) {
    out.desiredFlexibility = saleFlexibility(out.desiredFlexibility, framework);
  }
  adaptFareScenario(out, framework, toCheck, n);
  return { scenario: out, toComplete, toCheck };
}

// #937: a fare scenario chooses a cluster the provider declares, and its
// section is moved onto the chosen trip by the copy (fareSections.js).
// #1643: a through ticket asked by section is no fare: its section is moved
// the same way, and what to check of it is said in its own words.
function adaptFareScenario(out, framework, toCheck, needs) {
  if (out.desiredFareCluster) out.desiredFareCluster = fareClusterFor(out.desiredFareCluster, framework);
  if (Array.isArray(out.requestedSections) && out.requestedSections.length) {
    toCheck.push(arr(needs.throughTicket).length
      ? 'the provider must offer the section asked of the chosen journey, and no leg outside it (requestedSections)'
      : 'the provider must sell fares for the section asked on the chosen trip (requestedSections)');
  }
}

// #699: a passenger list of `count` passengers made from `source`: its own
// passengers first, then copies of them, each with its own reference, first
// name, e-mail and phone number.
function resizedPassengers(source, count) {
  const given = arr(source).filter(isObj);
  if (given.length === 0) return [];
  return Array.from({ length: count }, (_, i) => {
    const p = structuredClone(given[i % given.length]);
    p.reference = String(i + 1).padStart(5, '0');
    if (i >= given.length) makeDistinct(p, i + 1);
    return p;
  });
}

// #1780: the adults of a group list: the passengers as old as the oldest.
function adultsOf(source) {
  const given = arr(source).filter(isObj);
  const eldest = given.map((p) => String(p.dateOfBirth || '')).filter(Boolean).sort((a, b) => (a < b ? -1 : 1))[0];
  return eldest ? given.filter((p) => p.dateOfBirth === eldest) : given;
}

// A copied passenger made the n-th: its own first name, e-mail and phone number.
function makeDistinct(p, n) {
  const text = (key) => typeof p[key] === 'string';
  for (const key of ['firstName', 'updateFirstName'].filter(text)) p[key] = `${p[key]} ${n}`;
  for (const key of ['email', 'updateEmail'].filter(text)) p[key] = p[key].replace('@', `+${n}@`);
  for (const key of ['phoneNumber', 'updatePhoneNumber'].filter((k) => text(k) && /\d{3}$/.test(p[k]))) {
    p[key] = p[key].slice(0, -3) + String(n % 1000).padStart(3, '0');
  }
}

/**
 * The reference scenarios of a catalogue data file, adapted: the data file to
 * copy from, and per code what is left to complete or check. #699: a limit
 * entry gets a passenger list of its own, of the framework's maximum (or one
 * more); without a declared maximum it is left as it is (and cannot be copied).
 * #704: a sales-horizon entry departs on the horizon's last day, or the day after.
 * #705: the age entry gets a passenger list of its own, on the edges of the
 * framework's age ranges. #709: with `passengerUpdate: false` in the framework,
 * no scenario updates its passengers; #885: with `passengerUpdateScope:
 * 'MAIN'`, the main passenger only. #748: an entry sent as a trip
 * specification (`tripAs`) gets a trip of its own, of one leg; #759: one
 * sent by trip id keeps its search trip and asks by `offersByTripIds`.
 */
function adaptCatalogueDatafile(catalogueFile, entries, frameworkConfig) {
  const datafile = withCurrencies(withOfferOptions(withOfferRequestForms(catalogueFile, entries), entries), entries);
  const byCode = new Map(arr(entries).map((e) => [e.code, e]));
  const fw = frameworkOf(frameworkConfig);
  const notes = {};
  const lists = arr(datafile.passengersList).slice();
  const ids = { next: Math.max(0, ...lists.filter(isObj).map((l) => Number(l.id) || 0)) + 1 };
  const scenarios = arr(datafile.scenarios).map((sc) => {
    if (!isObj(sc) || !byCode.has(sc.code)) return sc;
    const entry = byCode.get(sc.code);
    const { scenario, toComplete, toCheck } = adaptReferenceScenario(sc, entry.needs, frameworkConfig);
    const source = lists.find((l) => isObj(l) && l.id === sc.passengersListId);
    const ownList = (passengers) => {
      lists.push({ id: ids.next, passengers });
      scenario.passengersListId = ids.next;
      ids.next += 1;
    };
    applyLimit(entry.limit, scenario, source, fw, { ownList, toCheck, toComplete });
    // #748: OSDM's DatedJourney requires the train number and the carrier.
    if (entry.tripAs === 'SPECIFICATION') {
      toCheck.push('the chosen train must have its number and operator code in Test Data: a trip specification names both');
    }
    // #937: the fares the provider gives on the chosen trip decide the model.
    if (entry.combinationModel) toCheck.push(`the provider's fares on the chosen trip must be combined by ${entry.combinationModel}`);
    // #759: the trip id comes from the provider's own trip search.
    if (entry.tripAs === 'TRIP_IDS' || (!entry.tripAs && isArmedValue(scenario.offersByTripIds))) {
      toCheck.push('the provider\'s POST /trips-collection must list a trip for the chosen train\'s stations and time');
    }
    // #709: a provider without the passenger update gets none.
    if (fw.passengerUpdate === false && isObj(scenario.salesFlowActions)) {
      scenario.salesFlowActions = { ...scenario.salesFlowActions, patchPassengers: false };
    }
    // #885: one that updates only the main passenger, that one.
    const steps = require('./undeclaredSteps');
    if (steps.mainPassengerOnly(fw) && steps.updatesPassengers(scenario)) scenario.passengerUpdateScope = 'MAIN';
    notes[sc.code] = { toComplete, toCheck };
    return scenario;
  });
  return { datafile: { ...datafile, scenarios, passengersList: lists }, notes };
}

// The fields of a trip that make a leg (as the editor's TRIP_LEG_FIELDS, #749).
const TRIP_LEG_FIELDS = ['origin', 'destination', 'startDatetime', 'endDatetime', 'vehicleNumber', 'operatorCode',
  'productCategoryRef', 'productCategoryName', 'productCategoryShortName'];

// #748: a search trip as a trip specification of one leg, under a new id.
// The copy then fills the leg from the train chosen (scenarioCopy mapToTrain).
function specificationTrip(entry, id) {
  const trip = isObj(entry.trip) ? entry.trip : {};
  const leg = Object.fromEntries(TRIP_LEG_FIELDS.filter((k) => trip[k] !== undefined && trip[k] !== '').map((k) => [k, trip[k]]));
  return { ...structuredClone(entry), id, tripType: 'SPECIFICATION', legs: [leg] };
}

/**
 * #748/#759: the catalogue data file with the entries sent in another form
 * than a search: a trip specification on a trip of its own (one per search
 * trip, however many entries use it), a trip id with `offersByTripIds` on.
 * An entry under the source's own code replaces it; a twin (`variantOf`) is
 * added after it, in the entries' order. The data file given is not changed.
 */
function withOfferRequestForms(datafile, entries) {
  const variants = arr(entries).filter((e) => e.tripAs);
  if (!variants.length) return datafile;
  const trips = arr(datafile.tripRequirements).slice();
  let next = Math.max(0, ...trips.filter(isObj).map((t) => Number(t.id) || 0)) + 1;
  const specTrip = new Map();
  const onSpecTrip = (scenario) => {
    const id = scenario.tripRequirementId;
    if (!specTrip.has(id)) {
      const entry = trips.find((t) => isObj(t) && t.id === id);
      if (!entry) return scenario;
      trips.push(specificationTrip(entry, next));
      specTrip.set(id, next);
      next += 1;
    }
    return { ...scenario, tripRequirementId: specTrip.get(id) };
  };
  const inForm = (sc, entry) => (entry.tripAs === 'SPECIFICATION'
    ? onSpecTrip(structuredClone(sc))
    : { ...structuredClone(sc), offersByTripIds: 'on' });
  const byOriginal = new Map();
  for (const e of variants) {
    const key = e.variantOf || e.code;
    byOriginal.set(key, [...(byOriginal.get(key) || []), e]);
  }
  const scenarios = arr(datafile.scenarios).flatMap((sc) => {
    const list = isObj(sc) ? byOriginal.get(sc.code) : null;
    if (!list) return [sc];
    const inPlace = list.find((e) => !e.variantOf);
    const twins = list.filter((e) => e.variantOf).map((e) => ({ ...inForm(sc, e), code: e.code, description: e.purpose }));
    return [inPlace ? inForm(sc, inPlace) : sc, ...twins];
  });
  return { ...datafile, scenarios, tripRequirements: trips };
}

/**
 * #780: the catalogue data file with the offer search probes: each twin
 * (`optionOf`, or `optionsOf` for a combination) is its source asking for
 * those option values alone, with
 * `offerSearchProbe` on; a flexibility probe also chooses that flexibility.
 * The probe entry itself gives way to its twins. The data file given is not
 * changed.
 */
function withOfferOptions(datafile, entries) {
  const probes = arr(entries).filter((e) => e.optionOf || e.optionsOf);
  if (!probes.length) return datafile;
  const scenarios = arr(datafile.scenarios).flatMap((sc) => {
    // #780 PR C: the not-declared probe is its own entry, not a twin.
    const twins = isObj(sc) ? probes.filter((e) => e.variantOf === sc.code || (e.notDeclared && e.code === sc.code)) : [];
    if (!twins.length) return [sc];
    return twins.map((e) => {
      const criteria = { serviceClass: [], travelClass: [], flexibilities: [], offerMode: null, requestedOfferParts: [] };
      const twin = { ...structuredClone(sc), code: e.code, description: e.purpose, offerSearchCriteria: criteria };
      if (e.notDeclared) twin.offerOptionExpectRejection = 'on';
      else twin.offerSearchProbe = 'on';
      for (const { field, value } of e.optionsOf || [e.optionOf]) {
        criteria[field] = field === 'offerMode' ? value : [value];
        if (field === 'flexibilities' && !e.notDeclared) twin.desiredFlexibility = value;
      }
      return twin;
    });
  });
  return { ...datafile, scenarios };
}

/**
 * #781: the catalogue data file with the currency entries: a twin per
 * currency sold asks for it; the default-currency entry asks none and expects
 * the default; the not-sold entry asks for its currency with the probe on.
 * The other criteria of the source stay. The data file given is not changed.
 */
function withCurrencies(datafile, entries) {
  const currencyEntries = arr(entries).filter((e) => e.currencyOf || e.expectedCurrencyOf);
  if (!currencyEntries.length) return datafile;
  const scenarios = arr(datafile.scenarios).flatMap((sc) => {
    if (!isObj(sc)) return [sc];
    const twins = currencyEntries.filter((e) => e.variantOf === sc.code);
    const own = currencyEntries.find((e) => !e.variantOf && e.code === sc.code);
    if (!twins.length && !own) return [sc];
    return (twins.length ? twins : [own]).map((e) => {
      const twin = { ...structuredClone(sc), code: e.code };
      if (e.variantOf) twin.description = e.purpose;
      const criteria = isObj(twin.offerSearchCriteria) ? twin.offerSearchCriteria : {};
      if (e.expectedCurrencyOf) {
        delete criteria.currency;
        twin.expectedCurrency = e.expectedCurrencyOf;
      } else {
        criteria.currency = e.currencyOf;
      }
      twin.offerSearchCriteria = criteria;
      if (e.notSold) twin.currencyExpectRejection = 'on';
      return twin;
    });
  });
  return { ...datafile, scenarios };
}

// What a limit entry takes from the framework: #699 its passenger count, #704
// its departure day, #705 its passengers' ages, #887 its reduction card and
// (PR 2) its product.
// Nothing when the framework does not declare it (the entry then cannot be
// copied).
function applyLimit(limit, scenario, source, fw, { ownList, toCheck, toComplete }) {
  // #937: the free child, apart so the chain stays under Sonar's limit.
  if (limit === 'FREE_CHILD') {
    applyFreeChildLimit(source, fw, ownList);
    return;
  }
  if (limit === 'SALES_HORIZON' || limit === 'OVER_SALES_HORIZON') {
    applyHorizonLimit(limit, scenario, fw);
  } else if (limit === 'AGE_RANGES') {
    const declared = ageRangesOf(fw);
    if (declared) ownList(agedPassengers(source?.passengers, declared, toCheck));
  } else if (limit === 'REDUCTION_CARDS') {
    applyCardLimit(source, fw, { ownList, toCheck });
  } else if (limit === 'NAMED_PRODUCTS') {
    applyProductLimit(scenario, fw, toComplete);
  } else if (limit === 'GROUP_TARIFF' || limit === 'OVER_GROUP_SIZE') {
    applyGroupLimit(limit, scenario, source, fw, { ownList, toComplete });
  } else if (limit) {
    const max = maxPassengersOf(fw);
    if (max) ownList(resizedPassengers(source?.passengers, limit === 'OVER_MAX_PASSENGERS' ? max + 1 : max));
  }
}

// #937: the free child is one year under the declared age; nothing without one.
function applyFreeChildLimit(source, fw, ownList) {
  const age = freeUnderAgeOf(fw);
  if (age) ownList(freeChildPassengers(source?.passengers, age));
}

// #937: the source's passengers, the child (an age on the day of travel) one
// year under the age the framework declares free, never below 0. #1045: only
// the youngest passenger given an age, so a family keeps its adult and its
// older child.
function freeChildPassengers(source, age) {
  const given = arr(source).filter(isObj);
  const ages = given.map((p) => p.bornYearsBeforeTravel).filter(Number.isInteger);
  const min = Math.min(...ages);
  const youngest = given.findIndex((p) => p.bornYearsBeforeTravel === min);
  return given.map((p, i) => {
    const out = structuredClone(p);
    if (i === youngest) {
      out.bornYearsBeforeTravel = Math.max(0, age - 1);
      delete out.bornDaysAfter;
    }
    return out;
  });
}

// #704: the last day of the sales horizon, or the day after.
function applyHorizonLimit(limit, scenario, fw) {
  const horizon = salesHorizonOf(fw);
  if (horizon) scenario.departureDaysFromToday = limit === 'OVER_SALES_HORIZON' ? horizon + 1 : horizon;
}

// #887: the card holder takes the provider's own card, declared: nothing is
// left to check about it.
function applyCardLimit(source, fw, { ownList, toCheck }) {
  const [card] = declaredCards(fw);
  if (!card) return;
  ownList(passengersWithCard(source?.passengers, card));
  const i = toCheck.indexOf(CARDS_TO_CHECK);
  if (i >= 0) toCheck.splice(i, 1);
}

// #887 PR 2: the scenario sells the provider's first declared product, by its
// code, in its flexibility when the product says one: nothing is left to
// complete about it.
function applyProductLimit(scenario, fw, toComplete) {
  const [product] = declaredProducts(fw);
  if (!product) return;
  scenario.expectedProduct = product.code;
  if (product.flexibility) scenario.desiredFlexibility = product.flexibility;
  const i = toComplete.indexOf(PRODUCT_TO_COMPLETE);
  if (i >= 0) toComplete.splice(i, 1);
}

// #887 PR 3: a group sale with the first declared group product, for a
// group its sizes take (the source's size, brought within them); or one
// passenger more than the first declared maximum, which the provider must
// refuse or answer without that product. #1780: that party is adults only: a
// tariff may count a child as half a passenger, or not at all, and a party with
// children is then inside the limit it is meant to pass.
function applyGroupLimit(limit, scenario, source, fw, { ownList, toComplete }) {
  const groups = declaredGroupProducts(fw);
  const product = limit === 'OVER_GROUP_SIZE' ? groups.find((g) => g.maxPassengers) : groups[0];
  if (!product) return;
  scenario.expectedProduct = product.code;
  if (product.flexibility) scenario.desiredFlexibility = product.flexibility;
  if (limit === 'OVER_GROUP_SIZE') {
    ownList(resizedPassengers(adultsOf(source?.passengers), product.maxPassengers + 1));
    scenario.expectedProductAbsent = 'on';
  } else {
    const given = arr(source?.passengers).filter(isObj).length;
    const count = Math.min(product.maxPassengers ?? Infinity, Math.max(product.minPassengers ?? 1, given));
    if (count !== given) ownList(resizedPassengers(source?.passengers, count));
  }
  const i = toComplete.indexOf(PRODUCT_TO_COMPLETE);
  if (i >= 0) toComplete.splice(i, 1);
}

// #705: the type, other than CHILD, a passenger of this age is priced as: the
// first of these the framework declares with a range holding the age.
const NEXT_TYPES = ['YOUTH', 'ADULT', 'SENIOR'];
function typeAtAge(age, { ranges, types }) {
  return NEXT_TYPES.find((t) => types.includes(t) && isObj(ranges[t]) && ranges[t].min <= age && age <= ranges[t].max) || null;
}

/**
 * #705: the three passengers of the age entry, on the framework's edges: a
 * child on the last day of the CHILD range, a passenger the day it leaves it
 * (priced as the declared type that holds that age, unchecked when none
 * does), an adult on the first day of the ADULT range. Copies; the source
 * list is not changed.
 */
function agedPassengers(source, declared, toCheck) {
  const leaving = declared.child.max + 1;
  const next = typeAtAge(leaving, declared);
  if (!next) toCheck.push(`the type a passenger of ${leaving} is priced as: no declared passenger type's age range holds ${leaving}`);
  const edges = [
    { bornYearsBeforeTravel: leaving, bornDaysAfter: 1, expectedPassengerType: 'CHILD' },
    { bornYearsBeforeTravel: leaving, bornDaysAfter: undefined, expectedPassengerType: next || undefined },
    { bornYearsBeforeTravel: declared.adult.min, bornDaysAfter: undefined, expectedPassengerType: 'ADULT' },
  ];
  return arr(source).slice(0, edges.length).map((p, i) => {
    const out = { ...structuredClone(p), ...edges[i] };
    for (const key of ['bornDaysAfter', 'expectedPassengerType']) if (out[key] === undefined) delete out[key];
    return out;
  });
}

// #699: the maximum number of passengers a framework declares, or null.
function maxPassengersOf(framework) {
  const n = framework?.maxPassengers;
  return Number.isInteger(n) && n >= 1 && n <= 999 ? n : null;
}

// #704: the sales horizon a framework declares, in days, or null.
function salesHorizonOf(framework) {
  const n = framework?.salesHorizonDays;
  return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : null;
}

// #1019: a train on the trip's own route (stop places compared by stopKey(),
// the server's one rule for a stop place of the Test Data). On the simulator the stop places choose what
// a scenario tests: tickets per passenger or per leg, the sales horizon…
const sameRoute = (train, trip) => Boolean(trip?.origin)
  && stopKey(train.origin) === stopKey(trip.origin) && stopKey(train.destination) === stopKey(trip.destination);

// #1019: a trip specification sends its train's number and carrier (OSDM
// DatedJourney): it can go only on a service naming both.
const namesBoth = (train, service) => Boolean(train.operatorCode) && Boolean(service?.vehicleNumber);

/**
 * The services of the Test Data a one-leg trip may go on, { train, index }:
 * every service of every train, but for a trip specification only those
 * naming their number and carrier; those of the trip's own route first.
 */
function trainServicesFor(trip, trains) {
  const spec = trip?.tripType === 'SPECIFICATION';
  const out = [];
  for (const train of arr(trains)) {
    const services = arr(train.services).length ? arr(train.services) : [{ index: 0 }];
    for (const s of services) {
      if (!spec || namesBoth(train, s)) out.push({ train, index: s.index ?? 0 });
    }
  }
  return [...out.filter((c) => sameRoute(c.train, trip)), ...out.filter((c) => !sameRoute(c.train, trip))];
}

/**
 * The journeys of the Test Data a trip of `legs` legs may go on: those of as
 * many legs, those of the trip's own route first (#1027: from its first stop
 * place to its last; on the simulator a two-leg journey from 0000095 gives a
 * ticket per leg, and a partial refund by leg needs it).
 */
function journeysFor(trip, journeys, legs) {
  const fit = arr(journeys).filter((j) => j.legs === legs);
  return [...fit.filter((j) => sameRoute(j, trip)), ...fit.filter((j) => !sameRoute(j, trip))];
}

/**
 * The train or journey of the Test Data to propose for a trip of the copy, as
 * the copy page writes it ("train::<id>::<service>" or "journey::<id>"), or
 * null when the Test Data has nothing that fits. `trip` is one of planCopy's
 * trips (`legs`, `needsJourney`, `tripType`, `origin`, `destination`);
 * `testData` the route's testDataChoices. A one-leg trip goes on a train of
 * its own route when there is one (#1019), a trip specification only on a
 * service naming its number and operator code; a trip of several legs on a
 * journey of as many, of its own route first (#1027).
 */
function suggestTrip(trip, testData) {
  const legs = Number(trip?.legs) || 1;
  const journeys = arr(testData?.journeys);
  if (trip?.needsJourney || legs > 1) {
    const same = journeysFor(trip, journeys, legs)[0];
    return same ? `journey::${same.id}` : null;
  }
  const trains = arr(testData?.trains);
  if (!trains.length) return journeys[0] ? `journey::${journeys[0].id}` : null;
  const first = trainServicesFor(trip, trains)[0];
  return first ? `train::${first.train.id}::${first.index}` : null;
}

// #959: the label planCopy() gives a trip an exchange is for.
const EXCHANGE_USE = ' (exchange)';
const isExchangeUse = (u) => String(u).endsWith(EXCHANGE_USE);
const routeOf = (train) => `${stopKey(train.origin)}>${stopKey(train.destination)}`;

// A train or journey of the Test Data on another route than any of `avoid`
// (suggestions of the sale trips), or null when the Test Data has none.
function otherRouteFor(trip, testData, avoid) {
  const legs = Number(trip?.legs) || 1;
  if (trip?.needsJourney || legs > 1) {
    const taken = new Set(avoid.filter((s) => s.startsWith('journey::')).map((s) => s.split('::')[1]));
    const other = journeysFor(trip, testData?.journeys, legs).find((j) => !taken.has(String(j.id)));
    return other ? `journey::${other.id}` : null;
  }
  const trains = arr(testData?.trains);
  const takenIds = new Set(avoid.filter((s) => s.startsWith('train::')).map((s) => s.split('::')[1]));
  const takenRoutes = new Set(trains.filter((t) => takenIds.has(String(t.id))).map(routeOf));
  // #1019: its own route first, and a trip specification on a named service.
  const other = trainServicesFor(trip, trains).find(({ train }) => !takenIds.has(String(train.id)) && !takenRoutes.has(routeOf(train)));
  return other ? `train::${other.train.id}::${other.index}` : null;
}

/**
 * #959: a proposed train or journey for each trip of a copy plan, by trip
 * id: suggestTrip() for each, but a trip an exchange is for goes on another
 * route than the sale trips of the scenarios exchanging to it. When the Test
 * Data has no other route, a trip used by exchanges only gets none (null),
 * one that is also a sale trip keeps suggestTrip()'s.
 */
function suggestTrips(trips, testData) {
  const list = arr(trips);
  const out = {};
  const saleOf = {};
  const exchangeCodes = (trip) => arr(trip.usedBy).filter(isExchangeUse).map((u) => u.slice(0, -EXCHANGE_USE.length));
  for (const trip of list) {
    // #1258: a request without a trip goes on no train.
    if (trip.nonTrip) { out[trip.id] = null; continue; }
    if (exchangeCodes(trip).length) continue;
    out[trip.id] = suggestTrip(trip, testData);
    for (const code of arr(trip.usedBy)) (saleOf[code] || (saleOf[code] = [])).push(out[trip.id]);
  }
  for (const trip of list) {
    if (trip.id in out) continue;
    const avoid = exchangeCodes(trip).flatMap((code) => saleOf[code] || []).filter(Boolean);
    const onlyExchanges = arr(trip.usedBy).every(isExchangeUse);
    out[trip.id] = otherRouteFor(trip, testData, avoid) ?? (onlyExchanges ? null : suggestTrip(trip, testData));
  }
  return out;
}

/**
 * The scenarios that cannot be copied from the catalogue as the Test Data
 * stands: one of their trips has several legs, and no journey of the Test
 * Data has as many (the same rule as `suggestTrip()`). `{ code: [legs] }`,
 * each count once, in order.
 */
function journeysMissing(trips, testData) {
  const counts = new Set(arr(testData?.journeys).map((j) => j.legs));
  const out = {};
  for (const trip of arr(trips)) {
    const legs = Number(trip?.legs) || 1;
    if (!(trip?.needsJourney || legs > 1) || counts.has(legs)) continue;
    for (const code of arr(trip.usedBy)) {
      const list = out[code] || (out[code] = []);
      if (!list.includes(legs)) list.push(legs);
    }
  }
  for (const list of Object.values(out)) list.sort((a, b) => a - b);
  return out;
}

module.exports = {
  adaptReferenceScenario, adaptCatalogueDatafile, resizedPassengers, suggestTrip, suggestTrips, journeysMissing, withOfferRequestForms, withOfferOptions, withCurrencies, OVERRULE_CODES,
};
