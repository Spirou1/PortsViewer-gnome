import Gio from "gi://Gio";
import GLib from "gi://GLib";

const EXCLUDED_PORTS = [5353, 631, 53];
let _uidMap = null;

export function exportClearCache() {
  _uidMap = null;
}

async function getUidMap() {
  if (_uidMap) return _uidMap;
  _uidMap = {};
  try {
    let file = Gio.File.new_for_path("/etc/passwd");
    return new Promise((resolve) => {
      file.load_contents_async(null, (file, res) => {
        try {
          let [ok, content] = file.load_contents_finish(res);
          if (ok) {
            let text = new TextDecoder().decode(content);
            text.split("\n").forEach((line) => {
              let parts = line.split(":");
              if (parts.length >= 3) _uidMap[parts[2]] = parts[0];
            });
          }
        } catch (e) {}
        resolve(_uidMap);
      });
    });
  } catch (e) {
    return _uidMap;
  }
}

function loadText(path) {
  return new Promise((resolve) => {
    try {
      let file = Gio.File.new_for_path(path);
      file.load_contents_async(null, (file, res) => {
        try {
          let [ok, content] = file.load_contents_finish(res);
          resolve(ok ? new TextDecoder().decode(content) : "");
        } catch (e) {
          resolve("");
        }
      });
    } catch (e) {
      resolve("");
    }
  });
}

async function getSocketUidByPort() {
  let files = await Promise.all([
    loadText("/proc/net/tcp"),
    loadText("/proc/net/tcp6"),
  ]);
  let uidByPort = {};
  for (let text of files) {
    for (let line of text.split("\n").slice(1)) {
      let parts = line.trim().split(/\s+/);
      if (parts.length < 8 || parts[3] !== "0A") continue;
      let portHex = parts[1].split(":")[1];
      if (portHex) uidByPort[parseInt(portHex, 16)] = parts[7];
    }
  }
  return uidByPort;
}

// Fetches /containers/json from a Docker socket, resolving "" on any failure
function fetchDockerContainers(socketPath, cancellable) {
  return new Promise((resolve) => {
    let connection = null;
    let fail = () => {
      connection?.close(null);
      resolve("");
    };

    let onRead = (buffer, res) => {
      try {
        buffer.splice_finish(res);
        let response = new TextDecoder().decode(
          buffer.steal_as_bytes().toArray(),
        );
        let [head, ...body] = response.split("\r\n\r\n");
        connection.close(null);
        resolve(/^HTTP\/1\.\d 200 /.test(head) ? body.join("\r\n\r\n") : "");
      } catch (e) {
        fail();
      }
    };

    let onWrite = (output, res) => {
      try {
        output.write_all_finish(res);
        let buffer = Gio.MemoryOutputStream.new_resizable();
        let flags =
          Gio.OutputStreamSpliceFlags.CLOSE_SOURCE |
          Gio.OutputStreamSpliceFlags.CLOSE_TARGET;
        let input = connection.get_input_stream();
        buffer.splice_async(
          input,
          flags,
          GLib.PRIORITY_DEFAULT,
          cancellable,
          onRead,
        );
      } catch (e) {
        fail();
      }
    };

    let onConnect = (client, res) => {
      try {
        connection = client.connect_finish(res);
        let request = new TextEncoder().encode(
          "GET /containers/json HTTP/1.0\r\n\r\n",
        );
        let output = connection.get_output_stream();
        output.write_all_async(
          request,
          GLib.PRIORITY_DEFAULT,
          cancellable,
          onWrite,
        );
      } catch (e) {
        fail();
      }
    };

    try {
      let client = new Gio.SocketClient({ timeout: 2 });
      let address = Gio.UnixSocketAddress.new(socketPath);
      client.connect_async(address, cancellable, onConnect);
    } catch (e) {
      fail();
    }
  });
}

// Maps published host TCP ports to container names from a Docker /containers/json response
export function parseDockerContainers(json) {
  let dockerNames = {};
  try {
    for (let container of JSON.parse(json)) {
      let name = (container.Names?.[0] || "").replace(/^\//, "");
      if (!name) continue;
      for (let mapping of container.Ports || []) {
        if (mapping.PublicPort && mapping.Type === "tcp")
          dockerNames[mapping.PublicPort] = name;
      }
    }
  } catch (e) {}
  return dockerNames;
}

// Looks up container names for published ports via the rootful and rootless Docker sockets
async function getDockerNames(cancellable) {
  let socketPaths = [
    "/var/run/docker.sock",
    GLib.build_filenamev([GLib.get_user_runtime_dir(), "docker.sock"]),
  ];
  let dockerNames = {};
  for (let socketPath of socketPaths) {
    if (!GLib.file_test(socketPath, GLib.FileTest.EXISTS)) continue;
    let json = await fetchDockerContainers(socketPath, cancellable);
    Object.assign(dockerNames, parseDockerContainers(json));
  }
  return dockerNames;
}

export async function getActiveDevPorts(cancellable = null) {
  const uidMap = await getUidMap();
  const uidByPort = await getSocketUidByPort();
  const dockerNames = await getDockerNames(cancellable);
  return new Promise((resolve) => {
    try {
      let proc = new Gio.Subprocess({
        argv: ["ss", "-ltnpeH"],
        flags:
          Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
      });
      proc.init(cancellable);

      let signalId = 0;
      if (cancellable) {
        signalId = cancellable.connect(() => {
          try {
            proc.force_exit();
          } catch (e) {}
        });
      }

      proc.communicate_utf8_async(null, cancellable, (proc, res) => {
        if (cancellable && signalId > 0) {
          cancellable.disconnect(signalId);
        }
        try {
          let [, stdout] = proc.communicate_utf8_finish(res);
          resolve(parseSsOutput(stdout || "", uidMap, uidByPort, dockerNames));
        } catch (e) {
          resolve([]);
        }
      });
    } catch (e) {
      resolve([]);
    }
  });
}

function normalizeAddress(rawAddress) {
  let address = rawAddress.replace(/:\d+$/, "");
  if (address.startsWith("[") && address.endsWith("]"))
    address = address.slice(1, -1);
  let mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) return mapped[1];
  return address;
}

export function parseSsOutput(output, uidMap, uidByPort, dockerNames = {}) {
  if (!output) return [];
  let lines = output.trim().split("\n");
  let activePorts = [];
  let seenPorts = new Set();

  for (let line of lines) {
    line = line.trim();
    if (!line) continue;

    let parts = line.split(/\s+/);
    let localAddress = parts[3];
    if (!localAddress) continue;

    let portMatch = localAddress.match(/:(\d+)$/);
    if (!portMatch) continue;

    let port = parseInt(portMatch[1], 10);
    let address = normalizeAddress(localAddress);
    if (EXCLUDED_PORTS.includes(port) || seenPorts.has(port)) continue;

    let processName = "Unknown";
    let pid = "-";

    let usersMatch = line.match(/users:\(\("([^"]+)",(?:pid|pgid)=(\d+)/);
    if (usersMatch) {
      processName = usersMatch[1];
      pid = usersMatch[2];
    } else {
      let cgroupMatch = line.match(/cgroup:[^ ]+\/([^/ ]+)\.service/);
      if (cgroupMatch && !cgroupMatch[1].startsWith("user@")) {
        processName = cgroupMatch[1]
          .replace(/\.service$/, "")
          .replace(/^system-/, "");
        processName =
          processName.charAt(0).toUpperCase() + processName.slice(1);
      }
    }

    if (line.includes("docker.service") && processName === "Unknown") {
      processName = "Docker";
    }

    if (dockerNames[port]) {
      processName = `Docker: ${dockerNames[port]}`;
    }

    let uid = uidByPort[port];
    if (uid === undefined) {
      let uidMatch = line.match(/uid:(\d+)/);
      if (uidMatch) uid = uidMatch[1];
    }
    let user = uid !== undefined ? uidMap[uid] || uid : "-";

    let isLocal =
      address.startsWith("127.") ||
      address === "::1" ||
      address === "localhost";

    seenPorts.add(port);
    activePorts.push({
      port: port,
      process: processName,
      pid: pid,
      user: user,
      localOnly: isLocal,
    });
  }

  return activePorts.sort((a, b) => a.port - b.port);
}
