"""The unused WARPING operation is no longer a system row the client can't delete."""


def test_seed_does_not_pin_a_warping_operation(db_session):
    from app.db.init_db import seed_operations
    from app.models.routing import Operation
    seed_operations(db_session)
    warping = db_session.query(Operation).filter(Operation.code == "WARPING").first()
    assert warping is None or not warping.is_system
    assert db_session.query(Operation).filter(Operation.code == "WEAVING").one().is_system
