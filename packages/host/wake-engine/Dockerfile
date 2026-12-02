# Builds the in-browser keyword spotter that `loopzero-host/talk-wake` runs: sherpa-onnx's KWS
# WebAssembly target, compiled from a pinned commit with a pinned Emscripten image. The models are
# not baked in (they are fetched and verified separately and written into the engine's memory file
# system at run time), so the output is the same for every wake phrase and every model.
#
# Run through `loopzero-talk-wake build-engine`, which verifies the output against the hashes
# pinned in `WAKE_ENGINE` (src/talk/wake-assets.ts). Two clean builds on 2026-12-02 gave
# bit-identical files. By hand:
#   docker build --no-cache --output type=local,dest=<dir> packages/host/wake-engine

# emscripten/emsdk:4.0.23, the version sherpa-onnx's build-wasm-simd-kws.sh names as known to work.
FROM emscripten/emsdk@sha256:86537645c51e44899812d29820ee3b64b96c321ebb2aba4416a04ceeb1bcde62 AS build

# sherpa-onnx v2.0.3. A commit, not the tag, so a moved tag cannot change what is built.
ARG SHERPA_ONNX_COMMIT=38016c6e0622e90bf417c35e8b47e0eb805af417
# Upstream reserves 512 MB up front; the int8 model needs far less, and memory still grows on demand.
ARG INITIAL_MEMORY=64MB
ARG BUILD_JOBS=4
# A fixed timestamp for anything that records one.
ENV SOURCE_DATE_EPOCH=0

WORKDIR /src/sherpa-onnx
RUN git init --quiet . \
  && git remote add origin https://github.com/k2-fsa/sherpa-onnx.git \
  && git fetch --quiet --depth 1 origin "${SHERPA_ONNX_COMMIT}" \
  && git switch --quiet --detach FETCH_HEAD \
  && test "$(git rev-parse HEAD)" = "${SHERPA_ONNX_COMMIT}"

# Three changes to the upstream target, each checked so a different upstream file fails the build:
# no model check and no --preload-file (the models are loaded at run time), no .data file to
# install, a smaller INITIAL_MEMORY, and FS exported so the worker can write the model files.
RUN set -eu; f=wasm/kws/CMakeLists.txt; \
  grep -q 'assets/decoder-epoch-12-avg-2-chunk-16-left-64.onnx")' "$f"; \
  sed -i '/^if(NOT EXISTS .*assets\/decoder-epoch-12-avg-2-chunk-16-left-64.onnx")/,/^endif()/d' "$f"; \
  grep -q -- '--preload-file' "$f"; \
  sed -i '/--preload-file/d' "$f"; \
  grep -q 'sherpa-onnx-wasm-kws-main.data' "$f"; \
  sed -i '/sherpa-onnx-wasm-kws-main.data/d' "$f"; \
  grep -q 'INITIAL_MEMORY=512MB' "$f"; \
  sed -i "s/INITIAL_MEMORY=512MB/INITIAL_MEMORY=${INITIAL_MEMORY}/" "$f"; \
  grep -q "EXPORTED_RUNTIME_METHODS=\['ccall'" "$f"; \
  sed -i "s/EXPORTED_RUNTIME_METHODS=\['ccall'/EXPORTED_RUNTIME_METHODS=['FS','ccall'/" "$f"; \
  ! grep -q -- '--preload-file' "$f"

WORKDIR /src/sherpa-onnx/build-wasm-simd-kws
RUN SHERPA_ONNX_IS_USING_BUILD_WASM_SH=ON emcmake cmake \
    -DCMAKE_INSTALL_PREFIX=./install \
    -DCMAKE_BUILD_TYPE=Release \
    -DSHERPA_ONNX_ENABLE_PYTHON=OFF \
    -DSHERPA_ONNX_ENABLE_TESTS=OFF \
    -DSHERPA_ONNX_ENABLE_CHECK=OFF \
    -DBUILD_SHARED_LIBS=OFF \
    -DSHERPA_ONNX_ENABLE_PORTAUDIO=OFF \
    -DSHERPA_ONNX_ENABLE_JNI=OFF \
    -DSHERPA_ONNX_ENABLE_C_API=ON \
    -DSHERPA_ONNX_ENABLE_TTS=OFF \
    -DSHERPA_ONNX_ENABLE_WEBSOCKET=OFF \
    -DSHERPA_ONNX_ENABLE_GPU=OFF \
    -DSHERPA_ONNX_ENABLE_WASM=ON \
    -DSHERPA_ONNX_ENABLE_WASM_KWS=ON \
    -DSHERPA_ONNX_ENABLE_BINARY=OFF \
    -DSHERPA_ONNX_LINK_LIBSTDCPP_STATICALLY=OFF \
    .. \
  && SHERPA_ONNX_IS_USING_BUILD_WASM_SH=ON make -j"${BUILD_JOBS}" \
  && make install \
  && mkdir -p /out \
  && cp install/bin/wasm/sherpa-onnx-wasm-kws-main.js install/bin/wasm/sherpa-onnx-wasm-kws-main.wasm \
     install/bin/wasm/sherpa-onnx-kws.js /out/ \
  && cp ../LICENSE /out/LICENSE.sherpa-onnx

FROM scratch
COPY --from=build /out/ /
