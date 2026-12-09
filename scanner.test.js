// Run with: gjs -m scanner.test.js
import System from "system";

import { parseDockerContainers, parseSsOutput } from "./scanner.js";

let failures = 0;

function test(name, fn) {
  try {
    fn();
    print(`ok - ${name}`);
  } catch (e) {
    failures++;
    print(`not ok - ${name}\n  ${e.message}`);
  }
}

function assertEqual(actual, expected) {
  let a = JSON.stringify(actual);
  let b = JSON.stringify(expected);
  if (a !== b) throw new Error(`expected ${b}, got ${a}`);
}

const dockerJson = JSON.stringify([
  {
    Names: ["/caddy-360"],
    Ports: [
      { IP: "0.0.0.0", PrivatePort: 8080, PublicPort: 8080, Type: "tcp" },
      { IP: "::", PrivatePort: 8080, PublicPort: 8080, Type: "tcp" },
      { IP: "0.0.0.0", PrivatePort: 443, PublicPort: 8443, Type: "tcp" },
      { PrivatePort: 443, Type: "udp" },
    ],
  },
  {
    Names: ["/php-360"],
    Ports: [{ PrivatePort: 9000, Type: "tcp" }],
  },
  {
    Names: ["/dns"],
    Ports: [{ IP: "0.0.0.0", PrivatePort: 53, PublicPort: 5300, Type: "udp" }],
  },
]);

const ssDockerLine = (port) =>
  `LISTEN 0      4096         0.0.0.0:${port}  0.0.0.0:* ino:339961 sk:3 cgroup:/system.slice/docker.service <->`;

test("maps published TCP host ports to container names", () => {
  assertEqual(parseDockerContainers(dockerJson), {
    8080: "caddy-360",
    8443: "caddy-360",
  });
});

test("ignores unpublished and UDP ports", () => {
  let dockerNames = parseDockerContainers(dockerJson);
  assertEqual(
    [9000, 443, 5300].map((p) => dockerNames[p]),
    [undefined, undefined, undefined],
  );
});

test("returns an empty map for invalid or empty responses", () => {
  assertEqual(parseDockerContainers(""), {});
  assertEqual(parseDockerContainers("not json"), {});
  assertEqual(parseDockerContainers('{"message":"error"}'), {});
});

test("labels Docker ports with the container name", () => {
  let ports = parseSsOutput(
    ssDockerLine(8443),
    {},
    {},
    parseDockerContainers(dockerJson),
  );
  assertEqual(ports[0].process, "Docker: caddy-360");
});

test("falls back to Docker when no container matches", () => {
  let ports = parseSsOutput(ssDockerLine(2019), {}, {}, {});
  assertEqual(ports[0].process, "Docker");
});

test("keeps working without a container map", () => {
  let ports = parseSsOutput(ssDockerLine(2019), {}, {});
  assertEqual(ports[0].process, "Docker");
});

if (failures > 0) {
  print(`\n${failures} test(s) failed`);
  System.exit(1);
}
print("\nAll tests passed");
