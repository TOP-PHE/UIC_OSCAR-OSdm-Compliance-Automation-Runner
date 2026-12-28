/*
Copyright UIC, Union Internationale des Chemins de fer
Licensed under the Apache License, Version 2.0 (the "License");
http://www.apache.org/licenses/LICENSE-2.0
*/

/**
 * offerFlexibility.js — the overall flexibility of an offer (#223).
 *
 * Read where an offer is chosen (offers.js) and where the chosen offer's
 * summary is held against its products (offerParts.js). The two functions
 * were part of offers.js until #1728 and were moved as they were; offers.js
 * still exports them. This module requires nothing.
 *
 * Not in strict mode: offers.js is not, and the code is as it was there.
 */
module.exports = {
  deriveOfferFlexibilityFromProducts,
  offerFlexibility,
};

// OSDM Flexibility ordered least → most restrictive. An offer's overall
// flexibility is the MOST RESTRICTIVE of its products: a multi-leg journey is
// only as flexible as its least-flexible leg (e.g. TGV FULL_FLEXIBLE + TER
// NON_FLEXIBLE → the offer is NON_FLEXIBLE). Unknown/vendor-specific values are
// ignored for the aggregation. (#223)
const FLEX_ORDER = ['FULL_FLEXIBLE', 'SEMI_FLEXIBLE', 'NON_FLEXIBLE'];

function deriveOfferFlexibilityFromProducts(offer) {
  const flits = ((offer?.products) || []).map(p => p?.flexibility).filter(Boolean);
  let result;
  flits.forEach(f => {
    const rank = FLEX_ORDER.indexOf(f);
    if (rank === -1) return; // unknown value → ignore for aggregation
    if (result === undefined || rank > FLEX_ORDER.indexOf(result)) result = f;
  });
  return result;
}

// Overall flexibility of an offer: the provider's offerSummary.overallFlexibility
// when present (it is OPTIONAL in OSDM), otherwise derived from the offer's
// products (#223 — providers that omit offerSummary). Returns undefined if
// neither is available.
function offerFlexibility(offer) {
  return (offer?.offerSummary?.overallFlexibility)
    || deriveOfferFlexibilityFromProducts(offer);
}
