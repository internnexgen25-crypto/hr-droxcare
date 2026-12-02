const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

function getLocalIP() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === "IPv4" && !net.internal) {
        return net.address;
      }
    }
  }
  return null;
}

const localIP = getLocalIP();
const nextBin = require.resolve(path.join("next", "dist", "bin", "next"));

const child = spawn(process.execPath, [nextBin, "dev", "-H", "0.0.0.0"], {
  stdio: ["inherit", "pipe", "inherit"],
});

child.stdout.on("data", (data) => {
  let output = data.toString();
  // When Next.js prints the Network line with 0.0.0.0, replace it with the real IP
  if (localIP) {
    output = output.replace(
      /Network:\s+http:\/\/0\.0\.0\.0:(\d+)/,
      `Network:        http://${localIP}:$1`
    );
  }
  process.stdout.write(output);
});

child.on("exit", (code) => process.exit(code ?? 0));
