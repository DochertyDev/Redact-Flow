"""Use the packaged suffix snapshot for Presidio's email recognizer."""
import tldextract

tldextract.extract = tldextract.TLDExtract(suffix_list_urls=(), cache_dir=None)
