#!/bin/zsh
# Builds the helper that Hal loads into Messages. Needs Apple's Command Line Tools (xcode-select --install).
set -eu
here=${0:A:h}
cd $here
clang -dynamiclib -fobjc-arc -O2 -Wall -framework Foundation -o hal-helper.dylib hal-helper.m
codesign --force --sign - hal-helper.dylib
echo "built $here/hal-helper.dylib"
