"use strict";
// Runtime IDs and image repositories are application-owned. Users select versions, never executable URLs.
const catalog = [
  {
    id: "python",
    name: "Python",
    publisher: "Python Software Foundation",
    license: "PSF",
    site: "https://www.python.org/",
    image: "docker.io/library/python",
    tags: ["3.14-slim", "3.13-slim"],
    commands: ["python3", "python"],
    ext: ["py"],
    sample: "print('Hello from Python')\n",
  },
  {
    id: "node",
    name: "Node.js",
    publisher: "OpenJS Foundation",
    license: "MIT",
    site: "https://nodejs.org/",
    image: "docker.io/library/node",
    tags: ["24-bookworm-slim", "22-bookworm-slim"],
    commands: ["node"],
    ext: ["js", "cjs", "mjs", "ts", "mts", "cts"],
    sample: "console.log('Hello from Node.js');\n",
  },
  {
    id: "go",
    name: "Go",
    publisher: "Go project",
    license: "BSD-3-Clause",
    site: "https://go.dev/dl/",
    image: "docker.io/library/golang",
    tags: ["1.27", "1.26"],
    commands: ["go"],
    version: ["version"],
    ext: ["go"],
    sample:
      'package main\nimport "fmt"\nfunc main() { fmt.Println("Hello from Go") }\n',
  },
  {
    id: "jdk",
    name: "Java JDK",
    publisher: "Eclipse Adoptium",
    license: "GPL-2.0 with Classpath Exception",
    site: "https://adoptium.net/",
    image: "docker.io/library/eclipse-temurin",
    tags: ["21-jdk", "17-jdk"],
    commands: ["java"],
    version: ["-version"],
    ext: ["java"],
    sample:
      'class Main { public static void main(String[] args) { System.out.println("Hello from Java"); } }\n',
  },
  {
    id: "gcc",
    name: "GCC · C and C++",
    publisher: "GNU Project",
    license: "GPL-3.0-or-later",
    site: "https://gcc.gnu.org/",
    image: "docker.io/library/gcc",
    tags: ["15", "14"],
    commands: ["gcc"],
    ext: ["c", "cc", "cxx", "cpp"],
    sample: '#include <stdio.h>\nint main(void) { puts("Hello from C"); }\n',
  },
  {
    id: "clang",
    name: "Clang · C and C++",
    publisher: "LLVM Project",
    license: "Apache-2.0 with LLVM exceptions",
    site: "https://clang.llvm.org/",
    commands: ["clang"],
    ext: ["c", "cc", "cxx", "cpp"],
  },
  {
    id: "dotnet",
    name: ".NET SDK",
    publisher: "Microsoft",
    license: "MIT",
    site: "https://dotnet.microsoft.com/",
    image: "mcr.microsoft.com/dotnet/sdk",
    tags: ["10.0"],
    commands: ["dotnet"],
    version: ["--list-sdks"],
    ext: ["cs", "csproj"],
    sample: 'Console.WriteLine("Hello from C#");\n',
  },
  {
    id: "rust",
    name: "Rust",
    publisher: "Rust project",
    license: "MIT or Apache-2.0",
    site: "https://www.rust-lang.org/",
    image: "docker.io/library/rust",
    tags: ["1-slim-bookworm", "1-bookworm"],
    commands: ["rustc"],
    ext: ["rs"],
    sample: 'fn main() { println!("Hello from Rust"); }\n',
  },
  {
    id: "php",
    name: "PHP",
    publisher: "PHP project",
    license: "PHP License",
    site: "https://www.php.net/",
    image: "docker.io/library/php",
    tags: ["8.4-cli", "8.3-cli"],
    commands: ["php"],
    ext: ["php"],
    sample: '<?php echo "Hello from PHP\\n";\n',
  },
  {
    id: "ruby",
    name: "Ruby",
    publisher: "Ruby project",
    license: "Ruby or BSD-2-Clause",
    site: "https://www.ruby-lang.org/",
    image: "docker.io/library/ruby",
    tags: ["3.4-slim", "3.3-slim"],
    commands: ["ruby"],
    ext: ["rb"],
    sample: 'puts "Hello from Ruby"\n',
  },
  {
    id: "kotlin",
    name: "Kotlin",
    publisher: "JetBrains",
    license: "Apache-2.0",
    site: "https://kotlinlang.org/",
    commands: ["kotlinc"],
    version: ["-version"],
    ext: ["kt"],
    sample: 'fun main() { println("Hello from Kotlin") }\n',
  },
  {
    id: "swift",
    name: "Swift",
    publisher: "Swift project",
    license: "Apache-2.0",
    site: "https://www.swift.org/",
    image: "docker.io/library/swift",
    tags: ["6.2", "6.1"],
    commands: ["swift"],
    ext: ["swift"],
    sample: 'print("Hello from Swift")\n',
  },
  {
    id: "bash",
    name: "Bash",
    publisher: "GNU Project",
    license: "GPL-3.0-or-later",
    site: "https://www.gnu.org/software/bash/",
    image: "docker.io/library/bash",
    tags: ["5.3", "5.2"],
    commands: ["bash"],
    ext: ["sh", "bash"],
    sample: 'echo "Hello from Bash"\n',
  },
  {
    id: "pwsh",
    name: "PowerShell",
    publisher: "Microsoft",
    license: "MIT",
    site: "https://github.com/PowerShell/PowerShell",
    image: "mcr.microsoft.com/powershell",
    tags: ["lts-debian-12"],
    commands: ["pwsh"],
    ext: ["ps1"],
    sample: 'Write-Output "Hello from PowerShell"\n',
  },
  {
    id: "sql",
    name: "SQLite",
    publisher: "SQLite project",
    license: "Public domain",
    site: "https://sqlite.org/",
    commands: ["sqlite3"],
    ext: ["sql"],
    sample: "SELECT 'Hello from SQLite';\n",
  },
  {
    id: "git",
    name: "Git",
    publisher: "Git project",
    license: "GPL-2.0",
    site: "https://git-scm.com/",
    commands: ["git"],
    category: "Version control",
  },
  {
    id: "gh",
    name: "GitHub CLI",
    publisher: "GitHub",
    license: "MIT",
    site: "https://cli.github.com/",
    commands: ["gh"],
    category: "Version control",
  },
  {
    id: "docker",
    name: "Docker CLI",
    publisher: "Docker",
    license: "Apache-2.0 (CLI)",
    site: "https://docs.docker.com/",
    commands: ["docker"],
    category: "Environments",
  },
  {
    id: "nmap",
    name: "Nmap",
    publisher: "Nmap Project",
    license: "NPSL",
    site: "https://nmap.org/",
    commands: ["nmap"],
    category: "Network diagnostics",
  },
  {
    id: "tshark",
    name: "TShark",
    publisher: "Wireshark Foundation",
    license: "GPL-2.0-or-later",
    site: "https://www.wireshark.org/",
    commands: ["tshark"],
    category: "Network diagnostics",
  },
  {
    id: "clamav",
    name: "ClamAV",
    publisher: "Cisco",
    license: "GPL-2.0",
    site: "https://www.clamav.net/",
    commands: ["clamscan"],
    category: "File inspection",
  },
];
const path = require("node:path");
function programSteps(id, name, out, api = path) {
  const item = catalog.find((x) => x.id === id),
    ext = api.extname(name).slice(1).toLowerCase();
  if (!item?.ext?.includes(ext))
    throw Error("Choose a saved source file supported by this runtime.");
  const binary = api.join(
    out,
    api === path && process.platform === "win32" ? "program.exe" : "program",
  );
  const executable = (cmd, ...args) => ({ cmd, args });
  switch (id) {
    case "gcc":
    case "clang": {
      const cpp = ext !== "c",
        driver = cpp ? (id === "gcc" ? "g++" : "clang++") : id;
      return [executable(driver, name, "-o", binary), executable(binary)];
    }
    case "rust":
      return [executable("rustc", name, "-o", binary), executable(binary)];
    case "go":
      return [
        executable("go", "build", "-o", binary, name),
        executable(binary),
      ];
    case "kotlin": {
      const jar = api.join(out, "program.jar");
      return [
        executable("kotlinc", name, "-include-runtime", "-d", jar),
        executable("java", "-jar", jar),
      ];
    }
    case "dotnet":
      return [
        executable(
          "dotnet",
          "run",
          ext === "cs" ? "--file" : "--project",
          name,
        ),
      ];
    case "pwsh":
      return [
        executable("pwsh", "-NoProfile", "-NonInteractive", "-File", name),
      ];
    case "sql":
      return [
        { cmd: "sqlite3", args: ["-batch", ":memory:"], stdinFile: name },
      ];
    default:
      return [executable(item.commands[0], name)];
  }
}
module.exports = { catalog, programSteps };
