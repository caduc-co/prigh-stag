STAG2 ?= .compiler
ifeq ($(SEED),1)
DRIVER = $(STAG2)/bootstrap/node $(STAG2)/bootstrap/seed/stag2_build.mjs
WEB_TARGET = js
else
DRIVER = $(STAG2)/bootstrap/node $(STAG2)/_build/stag2_build.mjs
WEB_TARGET = browser
endif
.PHONY: all compiler agent server web terminal acp review export test
.NOTPARALLEL:
all: agent server web terminal acp review export

compiler:
ifneq ($(SEED),1)
	$(MAKE) -C $(STAG2) stag2_build
endif
	mkdir -p dist

agent server terminal acp review export: compiler
	$(DRIVER) compile --target=js -o dist/$@.mjs $@

web: compiler
	$(DRIVER) compile --target=$(WEB_TARGET) -o dist/web.mjs web
	cp web/index.html web/style.css dist/

test: all
	node --test test/*.test.mjs acp/test.mjs review/test.mjs server/test.mjs agent/test.mjs export/test.mjs
