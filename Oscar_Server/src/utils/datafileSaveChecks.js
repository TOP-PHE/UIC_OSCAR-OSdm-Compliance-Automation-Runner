// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * datafileSaveChecks.js — what every writer of a data file checks before it
 * stores one: the save, the upload, the restore, the scenario copy, the
 * checklist's scenarios and the configuration import.
 *
 * First, what the file is once stored: its nesting and its stored size are
 * bounded whatever the stored file holds (datafileSize.js, #1717).
 *
 * Then each check looks at what the new file adds to the stored one, so a file
 * that already holds something refused today stays saveable:
 *  - no "{{" template in its text (datafileTemplates.js, NEW-10);
 *  - scenario codes and list ids that are identifiers (datafileIdentifiers.js);
 *  - systemInfoParameters holding its listed keys only (systemInfoParameters.js).
 *
 * A writer calls saveChecksRefusal() and nothing else: a test refuses a route
 * that calls one of the checks on its own.
 */

const { templatesAddedBy, saveRefusal } = require('./datafileTemplates');
const { identifierRefusal } = require('./datafileIdentifiers');
const { systemInfoRefusal } = require('./systemInfoParameters');
const { sizeRefusal } = require('./datafileSize');

/** The sentence for a data file that is not stored, or null. */
function saveChecksRefusal(stored, next) {
  return sizeRefusal(next)
    || saveRefusal(templatesAddedBy(stored, next))
    || identifierRefusal(stored, next)
    || systemInfoRefusal(stored, next);
}

module.exports = { saveChecksRefusal };
