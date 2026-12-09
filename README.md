# Ports Monitor

A simple GNOME Shell extension to monitor active development and system ports at a glance.

![Ports Monitor Screenshot](https://i.imgur.com/WGdfFAl.png)

## Installation

1. Copy the extension folder to your local extensions directory:
   ```bash
   cp -r . ~/.local/share/gnome-shell/extensions/portsviewer@enzospironelli.com.br
   ```
2. Restart GNOME Shell (Alt+F2, type `r` and Enter on X11, or log out and in on Wayland).
3. Enable the extension using **GNOME Extensions** or **Extension Manager**.


## Docker Support

Ports published by Docker containers show the container name (e.g. `Docker: my-app`). This needs access to the Docker socket, so add your user to the `docker` group as described in Docker's [Linux post-installation steps](https://docs.docker.com/engine/install/linux-postinstall/#manage-docker-as-a-non-root-user), then log out and back in:

```bash
sudo usermod -aG docker $USER
```

## Running tests

```bash
gjs -m scanner.test.js
```
