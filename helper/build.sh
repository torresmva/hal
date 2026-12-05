#!/bin/zsh
# Builds the typing helper. Needs Apple's Command Line Tools (xcode-select --install).
set -eu
here=${0:A:h}
cd $here
clang -dynamiclib -fobjc-arc -O2 -Wall -framework Foundation -o hal-typing.dylib hal-typing.m
codesign --force --sign - hal-typing.dylib
echo "built $here/hal-typing.dylib"
