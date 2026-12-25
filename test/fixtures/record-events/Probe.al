table 71001 "Chk Line"
{
    fields
    {
        field(1; "Header No."; Code[20]) { }
        field(2; "Line No."; Integer) { }
        field(3; Amount; Decimal) { }
        field(4; Category; Code[10]) { }
    }
    keys { key(PK; "Header No.", "Line No.") { Clustered = true; } }
}

codeunit 71002 "Chk Lib"
{
    procedure Make(No: Code[20]; N: Integer)
    var
        L: Record "Chk Line";
        I: Integer;
    begin
        for I := 1 to N do begin
            L.Init();
            L."Header No." := No;
            L."Line No." := I;
            L.Amount := I * 100;
            L.Insert(false);
        end;
    end;

    procedure ApplyDiscount(No: Code[20])
    var
        L: Record "Chk Line";
    begin
        L.SetRange("Header No.", No);
        if L.FindSet(true) then
            repeat
                L.Amount := L.Amount * 0.9;
                L.Modify(false);
            until L.Next() = 0;
    end;

    procedure RemoveSmall(No: Code[20])
    var
        L: Record "Chk Line";
    begin
        L.SetRange("Header No.", No);
        if L.FindSet() then
            repeat
                if L.Amount < 250 then
                    L.Delete(false);
            until L.Next() = 0;
    end;
}

codeunit 71003 "Chk Tests"
{
    Subtype = Test;

    [Test]
    procedure ModifyInLoop()
    var
        Lib: Codeunit "Chk Lib";
        L: Record "Chk Line";
    begin
        Lib.Make('H1', 3);
        Lib.ApplyDiscount('H1');
        L.Get('H1', 2);
        if L.Amount <> 180 then Error('got %1', L.Amount);
    end;

    [Test]
    procedure LoadsAndDeletes()
    var
        Lib: Codeunit "Chk Lib";
        L: Record "Chk Line";
    begin
        Lib.Make('H2', 3);
        Lib.RemoveSmall('H2');
        L.Get('H2', 2);
    end;

    [Test]
    procedure TwoCopiesRollback()
    var
        Lib: Codeunit "Chk Lib";
        A: Record "Chk Line";
        B: Record "Chk Line";
    begin
        Lib.Make('H3', 1);
        Commit();
        A.Get('H3', 1);
        B.Get('H3', 1);
        B.Amount := 500;
        B.Modify(false);
        A.Category := 'VIP';
        asserterror A.Modify(false);
        A.Get('H3', 1);
        if A.Amount <> 500 then Error('got %1', A.Amount);
    end;

    [Test]
    procedure RollbackUndoesInsert()
    var
        Lib: Codeunit "Chk Lib";
        A: Record "Chk Line";
    begin
        Lib.Make('H4', 1);
        asserterror Error('boom');
        A.Get('H4', 1);
    end;

    [Test]
    procedure OppositeOrder()
    var
        Lib: Codeunit "Chk Lib";
        Src: Record "Chk Line";
        Dst: Record "Chk Line";
    begin
        Lib.Make('H5', 3);
        Src.SetRange("Header No.", 'H5');
        Dst.SetRange("Header No.", 'H5');
        Src.FindSet();
        Dst.FindLast();
        repeat
            Dst.Amount := Src.Amount;
            Dst.Modify(false);
        until (Src.Next() = 0) or (Dst.Next(-1) = 0);
    end;
}
