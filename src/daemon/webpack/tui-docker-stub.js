/**
 * TUI builds replace `dockerode` with this stub: the terminal UI has no Docker
 * UI and cannot create Docker instances, while the real package drags in
 * grpc-js / protobufjs / ssh2 (about 1.6 MB of the bundle).
 *
 * The class shape matches the dockerode constructor; the daemon build keeps the
 * real package, so Docker support stays available in web mode.
 */
class DockerUnavailable {
  constructor() {
    throw new Error("当前 TUI 构建不包含 Docker 支持，无法启动 Docker 类型的实例");
  }
}

module.exports = DockerUnavailable;
