from app.services.work_center_service import follow_machine_name


def test_default_name_follows_the_new_machine():
    # Named after JC 04 by default, moved to JB 06: the queue must show JB 06.
    assert follow_machine_name("JC 04", "WO-1", "JC 04", "JB 06") == "JB 06"
    # No machine at creation -> named by code; a machine assigned later takes over.
    assert follow_machine_name("WO-1", "WO-1", None, "JB 06") == "JB 06"
    # Machine cleared -> back to the code.
    assert follow_machine_name("JC 04", "WO-1", "JC 04", None) == "WO-1"


def test_a_typed_name_is_kept():
    assert follow_machine_name("Rush order", "WO-1", "JC 04", "JB 06") == "Rush order"
