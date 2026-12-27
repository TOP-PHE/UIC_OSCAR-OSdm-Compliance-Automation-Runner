// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The Kubernetes objects of one run in a pod of its own (run isolation,
 * option 4, #1130): a Secret holding the run's inputs, and a Job running the
 * run image once. Pure: what the dispatcher sends to the API server.
 *
 * The pod is held to the "restricted" pod security standard and more: no
 * service account token, no service links, a read-only root file system
 * (its work folder and /tmp are emptyDirs, kept in memory unless the
 * dispatcher is told otherwise: #1307), every capability dropped, no
 * privilege escalation, the RuntimeDefault seccomp profile, never restarted.
 * The Job ends at the run's deadline and is removed after it.
 */

const MANAGED_BY = 'oscar-dispatcher';
const LABELS = Object.freeze({
  'app.kubernetes.io/name': 'oscar-run',
  'app.kubernetes.io/managed-by': MANAGED_BY,
});
const RUN_ID_LABEL = 'oscar.uic.org/run-id';
const CONTAINER = 'run';
// Where a run pod's work folder and /tmp are kept (RUN_WORK_FOLDERS). Each run
// copies the collection into its work folder, then writes its reports there:
// about 11 MB a run. On the node's disk, the run pods were the first writer
// of the test machine's one disk (671 MB in 200 s against 248 MB for the
// server), a disk that took 7 ms a write. In memory, those writes reach no
// disk; the folders count in the pod's memory limit, so each has a size it
// cannot pass.
const WORK_FOLDERS = Object.freeze(['memory', 'disk']);
const FOLDER_SIZES = Object.freeze({ work: '256Mi', tmp: '64Mi' });
// What a Job leaves once it ends, in case the dispatcher could not remove it.
const TTL_AFTER_FINISHED_S = 300;
// The pod has a little more than the run's own budget to send its results.
const DEADLINE_MARGIN_S = 120;
// How a run pod resolves a name (#1727). A cluster's own setting is ndots:5:
// a name with fewer than five dots is tried with each of the pod's search
// domains first (three of the cluster's, then the node's own), so a
// provider's "api.example.com" costs three failed questions or more, each
// asked twice (IPv4 and IPv6), before the one that answers, at every
// connection Bruno opens. With 2, a name with two dots or more is asked as
// it is first. The addresses a run pod is given inside the cluster are
// therefore written in full ("oscar-internal.oscar.svc.cluster.local"): the
// three-part form ("oscar-internal.oscar.svc") has two dots, and would be
// asked of the resolvers outside the cluster before the cluster's own.
const DNS_NDOTS = 2;

/** The label selector of every object the dispatcher makes. */
const MANAGED_SELECTOR = `app.kubernetes.io/managed-by=${MANAGED_BY}`;

/** The name of a run's Job and Secret. */
function jobNameOf(runId) {
  return `oscar-run-${runId}`;
}

/** The Secret holding the run pod's inputs (its environment). */
function runSecret({ runId, envName, envYml, env, resultsUrl }) {
  return {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: { name: jobNameOf(runId), labels: { ...LABELS, [RUN_ID_LABEL]: runId } },
    type: 'Opaque',
    stringData: {
      ...env,
      OSCAR_RUN_ID: runId,
      OSCAR_ENV_NAME: envName,
      OSCAR_RUN_ENV_YML: envYml,
      OSCAR_RESULTS_URL: resultsUrl,
    },
  };
}

// The emptyDir of one of a run pod's two folders. On disk, as before #1307:
// no size of its own, the node's disk is the limit.
function folderOf(name, where) {
  return where === 'disk' ? {} : { medium: 'Memory', sizeLimit: FOLDER_SIZES[name] };
}

/**
 * The Job of one run.
 * @param {object} run       { runId, deadlineSeconds }
 * @param {object} settings  { image, serviceAccount, cpuRequest, cpuLimit,
 *                             memoryRequest, memoryLimit, runtimeClass? }
 */
function runJob({ runId, deadlineSeconds }, settings) {
  return jobOf(jobNameOf(runId), { ...LABELS, [RUN_ID_LABEL]: runId }, deadlineSeconds, settings);
}

// RUN_POD_USER, "uid:group", both above 0 (#1438): the run pods' user and
// group, named in their pod (a scanner cannot see the image's). Empty: the
// platform's own (OpenShift chooses them, and refuses a fixed uid).
const POD_USER_RE = /^[1-9]\d{0,9}:[1-9]\d{0,9}$/;

function podUserOf(value) {
  if (!value || !POD_USER_RE.test(value)) return {};
  const [runAsUser, runAsGroup] = value.split(':').map(Number);
  return { runAsUser, runAsGroup };
}

// The Job of a run, or of a kept pod: one pod spec for both.
function jobOf(name, labels, deadlineSeconds, settings) {
  const podSpec = {
    restartPolicy: 'Never',
    serviceAccountName: settings.serviceAccount,
    automountServiceAccountToken: false,
    enableServiceLinks: false,
    securityContext: { runAsNonRoot: true, ...podUserOf(settings.podUser), seccompProfile: { type: 'RuntimeDefault' } },
    // The cluster's resolver and search domains stay (dnsPolicy is not named).
    dnsConfig: { options: [{ name: 'ndots', value: String(DNS_NDOTS) }] },
    containers: [{
      name: CONTAINER,
      image: settings.image,
      envFrom: [{ secretRef: { name } }],
      resources: {
        requests: { cpu: settings.cpuRequest, memory: settings.memoryRequest },
        limits: { cpu: settings.cpuLimit, memory: settings.memoryLimit },
      },
      securityContext: {
        allowPrivilegeEscalation: false,
        readOnlyRootFilesystem: true,
        capabilities: { drop: ['ALL'] },
      },
      volumeMounts: [{ name: 'work', mountPath: '/work' }, { name: 'tmp', mountPath: '/tmp' }],
    }],
    volumes: Object.keys(FOLDER_SIZES).map((name) => ({ name, emptyDir: folderOf(name, settings.workFolders) })),
  };
  if (settings.runtimeClass) podSpec.runtimeClassName = settings.runtimeClass;
  return {
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: { name, labels },
    spec: {
      backoffLimit: 0,
      activeDeadlineSeconds: deadlineSeconds + DEADLINE_MARGIN_S,
      ttlSecondsAfterFinished: TTL_AFTER_FINISHED_S,
      template: { metadata: { labels }, spec: podSpec },
    },
  };
}

// A pod kept for the runs of one batch (#1309; part 3 = #1320): the same
// image, whose entrypoint is then a kept pod (run-pod/keptPod.js), the same
// pod spec, and a Secret that holds nothing of a run.
const POD_ID_LABEL = 'oscar.uic.org/pod-id';

/** The name of a kept pod's Job and Secret. */
function podJobNameOf(podId) {
  return `oscar-pod-${podId}`;
}

/** The Secret holding a kept pod's inputs: its secret and the internal port. */
function keptPodSecret({ podId, podSecret, resultsUrl }) {
  return {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: { name: podJobNameOf(podId), labels: { ...LABELS, [POD_ID_LABEL]: podId } },
    type: 'Opaque',
    stringData: { OSCAR_POD_SECRET: podSecret, OSCAR_RESULTS_URL: resultsUrl },
  };
}

/** The Job of a kept pod, ending at its deadline. */
function keptPodJob({ podId, deadlineSeconds }, settings) {
  return jobOf(podJobNameOf(podId), { ...LABELS, [POD_ID_LABEL]: podId }, deadlineSeconds, settings);
}

/**
 * Whether a run pod would ask the resolvers outside the cluster for `host`
 * before the cluster's own: a Service's three-part name, "name.namespace.svc",
 * which has as many dots as DNS_NDOTS. Its full name, or "name.namespace",
 * is answered by the cluster first.
 */
function asksOutsideFirst(host) {
  const name = String(host || '').toLowerCase().replace(/\.$/, '');
  return name.endsWith('.svc') && name.split('.').length - 1 >= DNS_NDOTS;
}

/** The Secret's owner: the Job, so that removing the Job removes it too. */
function ownedBy(job) {
  return {
    metadata: {
      ownerReferences: [{ apiVersion: 'batch/v1', kind: 'Job', name: job.metadata.name, uid: job.metadata.uid }],
    },
  };
}

module.exports = {
  runSecret, runJob, ownedBy, jobNameOf, keptPodSecret, keptPodJob, podJobNameOf,
  LABELS, RUN_ID_LABEL, POD_ID_LABEL, CONTAINER, MANAGED_SELECTOR, DEADLINE_MARGIN_S, TTL_AFTER_FINISHED_S,
  WORK_FOLDERS, FOLDER_SIZES, POD_USER_RE, podUserOf, DNS_NDOTS, asksOutsideFirst,
};
