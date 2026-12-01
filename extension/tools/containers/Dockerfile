# SPDX-License-Identifier: GPL-2.0-or-later
# A headless GNOME Shell of another release, for running tools/verify.py against it.
# Built and run by tools/containers/verify.sh.
ARG BASE=ubuntu:25.10
FROM ${BASE}
ENV DEBIAN_FRONTEND=noninteractive
# End-of-life releases (24.10 for GNOME 47, 25.04 for 48) move to old-releases.
RUN apt-get update || { sed -i 's#http://\(archive\|security\).ubuntu.com#http://old-releases.ubuntu.com#' \
        /etc/apt/sources.list.d/ubuntu.sources && apt-get update; }
RUN apt-get install -y --no-install-recommends \
        gnome-shell gnome-shell-extension-prefs gnome-settings-daemon xwayland dbus dbus-x11 \
        dconf-cli dconf-service gsettings-desktop-schemas python3 python3-gi gir1.2-gtk-3.0 \
        gjs zip unzip nautilus gnome-calculator gnome-system-monitor transmission-gtk \
        libreoffice-writer libreoffice-gtk3 fonts-dejavu-core adwaita-icon-theme \
    && rm -rf /var/lib/apt/lists/*
# Xwayland aborts the shell unless it can create its socket here (24.10's image lacks it).
RUN mkdir -m 1777 -p /tmp/.X11-unix
# ubuntu images ship user "ubuntu" as uid 1000, matching a typical host user for the bind mount.
USER ubuntu
