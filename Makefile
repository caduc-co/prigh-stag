STAG2 ?= .compiler
ifeq ($(SEED),1)
DRIVER = $(STAG2)/bootstrap/node $(STAG2)/bootstrap/seed/stag2_build.mjs
WEB_TARGET = js
else
DRIVER = $(STAG2)/bootstrap/node $(STAG2)/_build/stag2_build.mjs
WEB_TARGET = browser
endif
NODE_APPS = agent server terminal acp review export desktop delegate mcp memory forge trees
.PHONY: all compiler $(NODE_APPS) web test
.NOTPARALLEL:
all: $(NODE_APPS) web

compiler:
ifneq ($(SEED),1)
	$(MAKE) -C $(STAG2) stag2_build
endif
	mkdir -p dist

$(NODE_APPS): compiler
	$(DRIVER) compile --target=js -o dist/$@.mjs $@

web: compiler
	$(DRIVER) compile --target=$(WEB_TARGET) -o dist/web.mjs web
	cp web/index.html web/style.css dist/
	cp wire/host.mjs dist/wire.mjs

test: all
	node --test test/*.test.mjs $(wildcard */test.mjs)
