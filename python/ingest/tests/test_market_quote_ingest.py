from unittest.mock import Mock

from high_signal_ingest.sources import markets
from high_signal_ingest.types import Event


def test_quote_batches_only_keep_the_first_linked_observation(monkeypatch):
    unlinked = {"source": "polymarket", "marketId": "market", "entityId": None}
    linked = {**unlinked, "entityId": "entity-1"}
    first_event, second_event = Mock(spec=Event), Mock(spec=Event)
    monkeypatch.setattr(markets, "fetch_polymarket", lambda *a, **kw: ([first_event], [unlinked]))
    monkeypatch.setattr(
        markets, "fetch_polymarket_firehose", lambda **kw: ([second_event], [linked, linked])
    )
    monkeypatch.setattr(markets, "fetch_manifold", lambda *a: ([], [{**unlinked, "marketId": "x"}]))
    monkeypatch.setattr(markets, "fetch_kalshi", lambda **kw: ([], []))

    events, quotes = markets.fetch_all()
    assert events == [first_event, second_event]
    assert quotes == [linked]
